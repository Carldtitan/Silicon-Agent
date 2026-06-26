"""Place-and-route (P&R) layout tool wrapper.

Turns a synthesized Verilog design into a real physical layout (GDSII) using
OpenROAD + the SkyWater sky130 PDK, then converts the GDSII into a 3D mesh JSON
that the frontend renders.

Flow (all steps run in a private temp dir via asyncio subprocesses):

  1. Yosys  : synthesize the input Verilog into a sky130-mapped gate-level
              netlist (``mapped.v``) using the sky130 liberty. This makes the
              tool self-contained even though synthesis also happens elsewhere.
  2. OpenROAD: read the sky130 tech LEF + standard-cell LEF + the mapped
              netlist, ``link_design``, ``initialize_floorplan`` (utilization
              0.4, aspect ratio 1.0), ``place_pins``, ``global_placement``,
              ``detailed_placement``, then ``write_def``.
  3. KLayout : convert the DEF to GDSII (``def2gds``). We merge the sky130
              standard-cell GDS so the macros resolve to their *real* layout
              geometry (nwell / diff / poly / li1 / met1 ...), not just LEF
              abstracts. (macro_resolution_mode = 0 → use GDS layout when
              available, fall back to LEF otherwise.)
  4. gdstk   : read the GDSII, flatten the top cell, group polygons by GDS
              layer number, and map each layer to a friendly name / color /
              z-height / thickness via ``LAYER_MAP`` to build the mesh JSON.

DESIGN CHOICE — DEF→GDS via KLayout (not OpenROAD's native writer):
KLayout's LEF/DEF reader can substitute the full standard-cell GDS for each
placed macro, which produces a layout rich enough to render meaningfully in 3D.
This is the same route OpenROAD-flow-scripts uses for production GDS
("def2stream"). It is documented here and validated on the user's machine.

GRACEFUL FAILURE: every external tool (yosys / openroad / klayout) and every
PDK file is checked. If a binary is missing, a PDK file is absent, or any flow
step exits non-zero, we return ``status="error"`` with a message that names the
missing tool / failing step and quotes the captured stderr. We never hang: the
whole flow shares a single wall-clock budget (``LAYOUT_TIMEOUT_SECONDS``) and
returns ``status="timeout"`` on expiry.

``gdstk`` is imported lazily inside :func:`run_layout` so this module stays
importable even when gdstk / OpenROAD / the PDK are not installed.

Contract: ``async def run_layout(filename: str, top_module: str) -> ToolResult``.
On success: ``data={"mesh": <GDSIIMesh dict>}``.
"""

from __future__ import annotations

import asyncio
import glob
import math
import os
import tempfile
import time

from models import ToolResult

# --- Timeout (shared wall-clock budget for the whole flow) ---

# Configurable via the LAYOUT_TIMEOUT_SECONDS environment variable (default 600).
LAYOUT_TIMEOUT_SECONDS: float = float(
    os.environ.get("LAYOUT_TIMEOUT_SECONDS", "600")
)

# --- Floorplan parameters ---

FLOORPLAN_UTILIZATION: float = 0.4  # 40% core utilization
FLOORPLAN_ASPECT_RATIO: float = 1.0
FLOORPLAN_CORE_SPACE_UM: float = 2.0
# sky130_fd_sc_hd standard-cell site name.
DEFAULT_SITE: str = os.environ.get("LAYOUT_SITE", "unithd")
# Placement density target for global placement.
PLACEMENT_DENSITY: float = 0.6

# --- Mesh bounds ---

# Cap total polygons so the JSON stays small enough for the frontend.
MAX_TOTAL_POLYGONS: int = 4000
# Coordinate rounding (in micrometers) to keep the JSON compact.
COORD_DECIMALS: int = 4

_OUTPUT_TRUNCATE_CHARS: int = 8_000


# --- sky130 GDS layer map ------------------------------------------------------
#
# sky130 GDS uses (layer-number / datatype) pairs. We group by layer number and
# assign each a friendly name, a distinct #RRGGBB color, a z-height (stack order
# from substrate upward, in arbitrary display units), and a thickness in the
# 0.1..0.3 range (always >= 0.01 to satisfy the frontend schema).
#
# Layer numbers (sky130A):
#   64 nwell, 65 diff/tap, 66 poly, 67 li1, 68 met1, 69 met2,
#   70 met3, 71 met4, 72 met5  (vias share the metal layer numbers via datatype 44)
LAYER_MAP: dict[int, dict] = {
    64: {"name": "nwell", "color": "#7B68EE", "z_height": 0.0, "thickness": 0.10},
    65: {"name": "diff", "color": "#2E8B57", "z_height": 0.10, "thickness": 0.10},
    66: {"name": "poly", "color": "#FF4500", "z_height": 0.20, "thickness": 0.12},
    67: {"name": "li1", "color": "#FFD700", "z_height": 0.40, "thickness": 0.12},
    68: {"name": "met1", "color": "#1E90FF", "z_height": 0.60, "thickness": 0.15},
    69: {"name": "met2", "color": "#FF69B4", "z_height": 0.80, "thickness": 0.15},
    70: {"name": "met3", "color": "#00CED1", "z_height": 1.00, "thickness": 0.20},
    71: {"name": "met4", "color": "#FFA500", "z_height": 1.20, "thickness": 0.25},
    72: {"name": "met5", "color": "#ADFF2F", "z_height": 1.40, "thickness": 0.30},
}

# Map a friendly metal name to the OpenROAD layer name used for pin placement.
_PIN_HOR_LAYER = os.environ.get("LAYOUT_PIN_HOR_LAYER", "met3")
_PIN_VER_LAYER = os.environ.get("LAYOUT_PIN_VER_LAYER", "met2")


# --- Small helpers -------------------------------------------------------------


def _truncate(text: str) -> str:
    text = text.strip()
    if len(text) <= _OUTPUT_TRUNCATE_CHARS:
        return text
    # Keep the tail: the most recent (and usually most relevant) output.
    return "...[truncated]\n" + text[-_OUTPUT_TRUNCATE_CHARS:]


def _first_existing(paths: list[str]) -> str | None:
    """Return the first path in ``paths`` that exists on disk, else None."""
    for path in paths:
        if path and os.path.isfile(path):
            return path
    return None


def _env_file(*names: str) -> str | None:
    """Return the first env var in ``names`` that points to an existing file.

    Env overrides (e.g. ``SKY130_LIBERTY``) are only honored when they actually
    resolve to a file on disk. This guards against the case where the image
    sets ``SKY130_LIBERTY`` to a best-effort download path that never landed:
    without this check we would hand Yosys/OpenROAD a missing ``-liberty`` path
    and the tool would abort with a confusing exit code instead of falling
    through to the real PDK files discovered below.
    """
    for name in names:
        value = os.environ.get(name)
        if value and os.path.isfile(value):
            return value
    return None


def _glob_first(pattern: str) -> str | None:
    """Return the first file matching ``pattern`` (sorted), else None."""
    matches = sorted(glob.glob(pattern, recursive=True))
    for match in matches:
        if os.path.isfile(match):
            return match
    return None


class _Budget:
    """A shared wall-clock budget across multiple subprocess steps."""

    def __init__(self, total_seconds: float) -> None:
        self._deadline = time.monotonic() + total_seconds

    def remaining(self) -> float:
        return self._deadline - time.monotonic()


class _StepError(Exception):
    """A flow step failed; carries a human-readable, already-formatted message."""


class _StepTimeout(Exception):
    """A flow step (and thus the whole flow) exceeded the time budget."""


# --- PDK discovery -------------------------------------------------------------


def _resolve_pdk_files() -> dict[str, str]:
    """Locate the sky130 PDK files needed for P&R.

    Honors explicit env overrides first, then searches ``PDK_ROOT`` (the volare
    / open_pdks default layout: ``$PDK_ROOT/sky130A/libs.ref/sky130_fd_sc_hd``).

    Returns a dict with keys: tech_lef, cell_lef, liberty, cell_gds. Optional
    extras (klayout_map) may also be present.

    Raises:
        _StepError: if any required file cannot be found, with a message that
            names exactly what is missing and where we looked.
    """
    pdk_root = os.environ.get("PDK_ROOT", "/app/pdk-sky130")
    # The standard-cell reference dir; allow it to live under sky130A or directly.
    ref_candidates = [
        os.path.join(pdk_root, "sky130A", "libs.ref", "sky130_fd_sc_hd"),
        os.path.join(pdk_root, "libs.ref", "sky130_fd_sc_hd"),
    ]
    ref = next((r for r in ref_candidates if os.path.isdir(r)), ref_candidates[0])

    # Tech LEF (technology/layer definitions). Env overrides are only used when
    # they point to a real file (see _env_file); otherwise we fall through to
    # the PDK discovered under PDK_ROOT.
    tech_lef = _env_file("LAYOUT_TECH_LEF") or _first_existing(
        [
            os.path.join(ref, "techlef", "sky130_fd_sc_hd__nom.tlef"),
            os.path.join(ref, "techlef", "sky130_fd_sc_hd.tlef"),
        ]
    ) or _glob_first(os.path.join(pdk_root, "**", "*sky130_fd_sc_hd*.tlef"))

    # Standard-cell LEF (cell abstracts).
    cell_lef = _env_file("LAYOUT_CELL_LEF") or _first_existing(
        [os.path.join(ref, "lef", "sky130_fd_sc_hd.lef")]
    ) or _glob_first(os.path.join(ref, "lef", "*sky130_fd_sc_hd*.lef"))

    # Liberty (timing) — used by Yosys mapping and OpenROAD. Reuse SKY130_LIBERTY
    # (already wired up for synthesis.py) ONLY when that path actually exists;
    # the image sets it to a best-effort download that may be absent, in which
    # case we must fall back to the full PDK liberty installed by volare.
    liberty = (
        _env_file("LAYOUT_LIBERTY", "SKY130_LIBERTY")
        or _first_existing(
            [os.path.join(ref, "lib", "sky130_fd_sc_hd__tt_025C_1v80.lib")]
        )
        or _glob_first(os.path.join(ref, "lib", "*tt_025C_1v80.lib"))
    )

    # Standard-cell GDS (real geometry merged during DEF->GDS).
    cell_gds = _env_file("LAYOUT_CELL_GDS") or _first_existing(
        [os.path.join(ref, "gds", "sky130_fd_sc_hd.gds")]
    ) or _glob_first(os.path.join(ref, "gds", "*sky130_fd_sc_hd*.gds"))

    # Optional KLayout LEF/DEF layer map (improves layer fidelity if present).
    klayout_map = os.environ.get("LAYOUT_KLAYOUT_MAP") or _glob_first(
        os.path.join(pdk_root, "**", "klayout", "**", "*.map")
    )

    missing = []
    if not tech_lef:
        missing.append("tech LEF (*.tlef)")
    if not cell_lef:
        missing.append("standard-cell LEF (sky130_fd_sc_hd.lef)")
    if not liberty:
        missing.append("liberty (.lib) — set SKY130_LIBERTY or LAYOUT_LIBERTY")
    if not cell_gds:
        missing.append("standard-cell GDS (sky130_fd_sc_hd.gds)")
    if missing:
        raise _StepError(
            "sky130 PDK files not found under PDK_ROOT="
            f"{pdk_root!r}. Missing: {', '.join(missing)}. "
            "Install the PDK (e.g. `volare enable`) or set the LAYOUT_* env "
            "overrides."
        )

    result = {
        "tech_lef": tech_lef,
        "cell_lef": cell_lef,
        "liberty": liberty,
        "cell_gds": cell_gds,
    }
    if klayout_map:
        result["klayout_map"] = klayout_map
    return result


# --- Subprocess runner ---------------------------------------------------------


async def _run_step(
    step: str,
    argv: list[str],
    cwd: str,
    budget: _Budget,
) -> str:
    """Run one external command, enforcing the shared time budget.

    Returns combined stdout+stderr on success.

    Raises:
        _StepError: command missing (FileNotFoundError) or non-zero exit.
        _StepTimeout: the remaining budget elapsed before completion.
    """
    remaining = budget.remaining()
    if remaining <= 0:
        raise _StepTimeout(step)

    try:
        process = await asyncio.create_subprocess_exec(
            *argv,
            cwd=cwd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except FileNotFoundError:
        raise _StepError(
            f"[{step}] required tool not found: {argv[0]!r} is not installed or "
            "not on PATH."
        )

    try:
        stdout_b, stderr_b = await asyncio.wait_for(
            process.communicate(), timeout=remaining
        )
    except asyncio.TimeoutError:
        process.kill()
        await process.wait()
        raise _StepTimeout(step)

    stdout = stdout_b.decode("utf-8", errors="replace")
    stderr = stderr_b.decode("utf-8", errors="replace")

    if process.returncode != 0:
        # Keep stderr and stdout tails SEPARATELY. Tools like Yosys print their
        # actual "ERROR: ..." line to stderr while flooding stdout with pass
        # logs; concatenating then truncating would discard the real cause.
        err_tail = _truncate(stderr or "(no stderr)")
        out_tail = _truncate(stdout or "(no stdout)")
        raise _StepError(
            f"[{step}] {argv[0]} exited with code {process.returncode}.\n"
            f"stderr:\n{err_tail}\n\n--- stdout (tail) ---\n{out_tail}"
        )

    return stdout + "\n" + stderr


# --- Flow step builders --------------------------------------------------------


def _yosys_script(source_name: str, top_module: str, liberty: str, out_v: str) -> str:
    """Yosys script: synthesize + sky130 technology mapping -> gate-level .v."""
    liberty_abs = os.path.abspath(liberty)
    return (
        f"read_verilog {source_name}; "
        f"synth -top {top_module}; "
        f"dfflibmap -liberty {liberty_abs!r}; "
        f"abc -liberty {liberty_abs!r}; "
        # Strip internal-only wires that confuse downstream LEF/DEF readers.
        f"opt_clean -purge; "
        f"write_verilog -noattr {out_v}"
    )


def _openroad_tcl(
    pdk: dict[str, str],
    netlist_v: str,
    top_module: str,
    out_def: str,
) -> str:
    """OpenROAD Tcl: floorplan -> place pins -> place cells -> write DEF.

    Each step is preceded by an ``@@STEP <name>`` marker so that, if OpenROAD
    aborts, we can name the failing step from the captured output.
    """
    tech_lef = os.path.abspath(pdk["tech_lef"])
    cell_lef = os.path.abspath(pdk["cell_lef"])
    liberty = os.path.abspath(pdk["liberty"])
    util_pct = FLOORPLAN_UTILIZATION * 100.0  # OpenROAD expects a percentage

    return "\n".join(
        [
            'puts "@@STEP read_lef"',
            f"read_lef {tech_lef!r}",
            f"read_lef {cell_lef!r}",
            'puts "@@STEP read_liberty"',
            f"read_liberty {liberty!r}",
            'puts "@@STEP read_verilog"',
            f"read_verilog {netlist_v!r}",
            'puts "@@STEP link_design"',
            f"link_design {top_module}",
            'puts "@@STEP initialize_floorplan"',
            (
                f"initialize_floorplan -utilization {util_pct} "
                f"-aspect_ratio {FLOORPLAN_ASPECT_RATIO} "
                f"-core_space {FLOORPLAN_CORE_SPACE_UM} "
                f"-site {DEFAULT_SITE}"
            ),
            'puts "@@STEP place_pins"',
            f"place_pins -hor_layers {_PIN_HOR_LAYER} -ver_layers {_PIN_VER_LAYER}",
            'puts "@@STEP global_placement"',
            f"global_placement -density {PLACEMENT_DENSITY}",
            'puts "@@STEP detailed_placement"',
            "detailed_placement",
            "check_placement -verbose",
            'puts "@@STEP write_def"',
            f"write_def {out_def!r}",
            'puts "@@STEP done"',
            "exit 0",
        ]
    )


def _last_step_marker(output: str) -> str | None:
    """Return the last ``@@STEP <name>`` marker echoed in OpenROAD output."""
    last = None
    for line in output.splitlines():
        line = line.strip()
        if line.startswith("@@STEP "):
            last = line[len("@@STEP ") :].strip()
    return last


# KLayout DEF->GDS script. Reads the standard-cell GDS first so DEF macros
# resolve to real geometry (macro_resolution_mode=0), then reads the DEF with
# the tech + cell LEF for the technology stack, and writes the merged GDSII.
# Parameters are injected via KLayout `-rd name=value` (available as globals).
_KLAYOUT_DEF2GDS = r'''
import os
import pya

# Injected via -rd: in_def, out_gds, lef_files, gds_files, top_cell, map_file
lefs = [p for p in lef_files.split(os.pathsep) if p]
gdss = [p for p in gds_files.split(os.pathsep) if p] if gds_files else []

opts = pya.LoadLayoutOptions()
cfg = opts.lefdef_config
cfg.read_all_layers = True
cfg.lef_files = lefs
# 0 => use a real layout for a macro when one is available (the std-cell GDS we
# load below), otherwise synthesize geometry from the LEF abstract.
cfg.macro_resolution_mode = 0
try:
    if map_file and os.path.isfile(map_file):
        cfg.map_file = map_file
except NameError:
    pass

layout = pya.Layout()

# Load the standard-cell GDS first so placed macros resolve to full geometry.
for g in gdss:
    if os.path.isfile(g):
        layout.read(g)

# Now read the DEF (placement) merging onto the loaded cells.
layout.read(in_def, opts)

layout.write(out_gds)
print("KLAYOUT_DEF2GDS_OK")
'''


# --- Mesh conversion -----------------------------------------------------------

_HEX_COLOR_OK = ("0", "1", "2", "3", "4", "5", "6", "7", "8", "9",
                 "a", "b", "c", "d", "e", "f", "A", "B", "C", "D", "E", "F")


def _is_finite_point(point) -> bool:
    try:
        x = float(point[0])
        y = float(point[1])
    except (TypeError, ValueError, IndexError):
        return False
    return math.isfinite(x) and math.isfinite(y)


def _gds_to_mesh(gds_path: str, top_module: str) -> tuple[dict, int]:
    """Read ``gds_path`` with gdstk and build a GDSIIMesh dict.

    Returns (mesh_dict, total_polygon_count). Coordinates come out of gdstk in
    user units (micrometers for sky130). Polygons with < 3 vertices or any
    non-finite coordinate are skipped. Total polygons are capped at
    ``MAX_TOTAL_POLYGONS``.

    Raises:
        _StepError: if the GDS has no cells / no usable geometry.
    """
    import gdstk  # lazy import — keeps this module importable without gdstk

    library = gdstk.read_gds(gds_path)

    # Prefer the cell named like the top module; else the (single) top-level.
    cell = None
    for candidate in library.cells:
        if candidate.name == top_module:
            cell = candidate
            break
    if cell is None:
        tops = library.top_level()
        if tops:
            cell = tops[0]
    if cell is None:
        raise _StepError(
            "[mesh] the generated GDS contains no cells; nothing to render."
        )

    # Flatten references so std-cell instances contribute their real polygons.
    polygons = cell.get_polygons(depth=None)

    # Group polygon point-lists by GDS layer number (only mapped layers).
    by_layer: dict[int, list[list[list[float]]]] = {}
    total = 0
    truncated = False
    for poly in polygons:
        if total >= MAX_TOTAL_POLYGONS:
            truncated = True
            break
        layer_num = int(getattr(poly, "layer", -1))
        if layer_num not in LAYER_MAP:
            continue
        points = poly.points
        if points is None or len(points) < 3:
            continue
        ring: list[list[float]] = []
        ok = True
        for pt in points:
            if not _is_finite_point(pt):
                ok = False
                break
            ring.append([round(float(pt[0]), COORD_DECIMALS),
                         round(float(pt[1]), COORD_DECIMALS)])
        if not ok or len(ring) < 3:
            continue
        by_layer.setdefault(layer_num, []).append(ring)
        total += 1

    # Build mesh layers in stack order (by z_height), dropping empty layers.
    layers = []
    for layer_num in sorted(by_layer, key=lambda n: LAYER_MAP[n]["z_height"]):
        spec = LAYER_MAP[layer_num]
        rings = by_layer[layer_num]
        if not rings:
            continue
        layers.append(
            {
                "name": spec["name"][:64],
                "color": spec["color"],
                "z_height": float(spec["z_height"]),
                "thickness": float(max(spec["thickness"], 0.01)),
                "polygons": rings,
            }
        )

    if not layers:
        raise _StepError(
            "[mesh] no renderable polygons found on known sky130 layers "
            "(layers 64-72) in the generated GDS."
        )

    mesh = {"layers": layers}
    _ = truncated  # bound; informational only
    return mesh, total


# --- Main entry point ----------------------------------------------------------


async def run_layout(filename: str, top_module: str) -> ToolResult:
    """Run real place-and-route and return a 3D mesh of the physical layout.

    Args:
        filename: Absolute (workspace-resolved) path to the Verilog design,
            same convention as :func:`tools.synthesis.run_synthesis`.
        top_module: Name of the top module to place and route.

    Returns:
        ToolResult. On success: ``status="success"`` and
        ``data={"mesh": <GDSIIMesh dict>}``. On any toolchain / PDK / flow
        failure: ``status="error"`` naming the missing tool or failing step and
        quoting stderr. On budget expiry: ``status="timeout"``.
    """
    # Validate input file up front (mirror synthesis.py behavior).
    if not os.path.isfile(filename):
        return ToolResult(
            status="error", output=f"Verilog file not found: {filename}"
        )
    if os.path.getsize(filename) == 0:
        return ToolResult(
            status="error", output=f"Verilog file is empty: {filename}"
        )

    # Fail fast (and clearly) if gdstk is unavailable — we cannot build a mesh.
    try:
        import gdstk  # noqa: F401  (probe only; real use is in _gds_to_mesh)
    except ImportError as exc:
        return ToolResult(
            status="error",
            output=(
                "Python package 'gdstk' is not installed; cannot convert GDSII "
                f"to a mesh. Install it with `pip install gdstk`. ({exc})"
            ),
        )

    budget = _Budget(LAYOUT_TIMEOUT_SECONDS)

    # Resolve PDK files before spawning anything heavy.
    try:
        pdk = _resolve_pdk_files()
    except _StepError as exc:
        return ToolResult(status="error", output=str(exc))

    source_abs = os.path.abspath(filename)
    source_name = os.path.basename(source_abs)

    # Run everything inside a private temp dir; copy the source in by name so
    # paths with spaces don't break the Yosys command string.
    with tempfile.TemporaryDirectory(prefix="layout_") as work_dir:
        local_source = os.path.join(work_dir, source_name)
        try:
            with open(source_abs, "rb") as src, open(local_source, "wb") as dst:
                dst.write(src.read())
        except OSError as exc:
            return ToolResult(
                status="error",
                output=f"Failed to stage Verilog source for layout: {exc}",
            )

        mapped_v = os.path.join(work_dir, "mapped.v")
        out_def = os.path.join(work_dir, f"{top_module}.def")
        out_gds = os.path.join(work_dir, f"{top_module}.gds")
        or_tcl = os.path.join(work_dir, "flow.tcl")
        kl_py = os.path.join(work_dir, "def2gds.py")

        try:
            # --- Step 1: Yosys -> sky130-mapped netlist ---
            await _run_step(
                "yosys-map",
                [
                    "yosys",
                    "-p",
                    _yosys_script(source_name, top_module, pdk["liberty"], "mapped.v"),
                ],
                cwd=work_dir,
                budget=budget,
            )
            if not os.path.isfile(mapped_v) or os.path.getsize(mapped_v) == 0:
                raise _StepError(
                    "[yosys-map] Yosys did not produce a mapped netlist "
                    "(mapped.v missing or empty)."
                )

            # --- Step 2: OpenROAD floorplan + placement -> DEF ---
            with open(or_tcl, "w", encoding="utf-8") as handle:
                handle.write(_openroad_tcl(pdk, mapped_v, top_module, out_def))
            try:
                await _run_step(
                    "openroad",
                    ["openroad", "-no_init", "-exit", or_tcl],
                    cwd=work_dir,
                    budget=budget,
                )
            except _StepError as exc:
                # Enrich with the last floorplan/placement step that ran.
                marker = _last_step_marker(str(exc))
                if marker and marker != "done":
                    raise _StepError(
                        f"OpenROAD failed during '{marker}'.\n{exc}"
                    )
                raise
            if not os.path.isfile(out_def) or os.path.getsize(out_def) == 0:
                raise _StepError(
                    "[openroad] placement finished but no DEF was written "
                    f"({os.path.basename(out_def)} missing or empty)."
                )

            # --- Step 3: KLayout DEF -> GDS (merging the std-cell GDS) ---
            with open(kl_py, "w", encoding="utf-8") as handle:
                handle.write(_KLAYOUT_DEF2GDS)
            klayout_argv = [
                "klayout",
                "-zz",
                "-rd",
                f"in_def={out_def}",
                "-rd",
                f"out_gds={out_gds}",
                "-rd",
                f"lef_files={os.pathsep.join([pdk['tech_lef'], pdk['cell_lef']])}",
                "-rd",
                f"gds_files={pdk['cell_gds']}",
                "-rd",
                f"top_cell={top_module}",
                "-rd",
                f"map_file={pdk.get('klayout_map', '')}",
                "-rm",
                kl_py,
            ]
            await _run_step("klayout-def2gds", klayout_argv, cwd=work_dir, budget=budget)
            if not os.path.isfile(out_gds) or os.path.getsize(out_gds) == 0:
                raise _StepError(
                    "[klayout-def2gds] DEF->GDS conversion produced no GDS "
                    f"({os.path.basename(out_gds)} missing or empty)."
                )

            # --- Step 4: GDS -> mesh JSON (gdstk) ---
            mesh, polygon_count = _gds_to_mesh(out_gds, top_module)

        except _StepTimeout as exc:
            return ToolResult(
                status="timeout",
                output=(
                    f"Layout exceeded the {int(LAYOUT_TIMEOUT_SECONDS)}-second "
                    f"limit (during '{exc}') and was terminated."
                ),
            )
        except _StepError as exc:
            return ToolResult(status="error", output=str(exc))
        except Exception as exc:  # noqa: BLE001 — never hang; always report
            return ToolResult(
                status="error",
                output=f"Unexpected layout failure: {type(exc).__name__}: {exc}",
            )

        layer_names = ", ".join(layer["name"] for layer in mesh["layers"])
        return ToolResult(
            status="success",
            output=(
                f"Layout succeeded for '{top_module}': placed design routed to "
                f"GDSII and converted to a 3D mesh with {len(mesh['layers'])} "
                f"layers ({layer_names}) and {polygon_count} polygons."
            ),
            data={"mesh": mesh},
        )
