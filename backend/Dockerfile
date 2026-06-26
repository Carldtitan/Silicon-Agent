# Production image for the Silicon Agent backend.
# Requirements: 16.1 (Ubuntu 22.04 + EDA toolchain + FastAPI app),
# 16.2 (expose 8080, uvicorn on 0.0.0.0:8080, respond within 30s),
# 16.7 (GET /api/health returns 200).
#
# NOTE: This image is intentionally multi-GB. The place-and-route (P&R) layout
# stage (tools/layout.py) needs OpenROAD, KLayout, and the full sky130 PDK
# (standard-cell LEF/GDS + liberty). Those are large but required for real P&R.

# --- Stage: OpenROAD ----------------------------------------------------------
# We pull a prebuilt OpenROAD from the official OpenROAD-flow-scripts (ORFS)
# image and copy its install tree into the final image. ORFS is built on
# Ubuntu 22.04, so the binaries are ABI-compatible with our final base once we
# apt-install the matching runtime libraries below. If this tag/path ever
# changes upstream, override with --build-arg or adjust the COPY path.
ARG ORFS_IMAGE=openroad/orfs:latest
FROM ${ORFS_IMAGE} AS openroad

# --- Final image --------------------------------------------------------------
FROM ubuntu:22.04

# Avoid interactive prompts (e.g. tzdata) during apt installs.
ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

# Install the EDA toolchain (Yosys, Verilator, Icarus Verilog) plus Python 3.
# KLayout (def2gds for the layout stage) and OpenROAD's runtime shared
# libraries are added here too. KLayout ships in the Ubuntu 22.04 "universe"
# repo. The libqt5*/libtcl/libreadline/libgomp packages satisfy the dynamic
# dependencies of the OpenROAD binary copied from the ORFS stage.
RUN apt-get update && apt-get install -y --no-install-recommends \
        yosys \
        verilator \
        iverilog \
        klayout \
        python3 \
        python3-pip \
        python3-dev \
        libpython3.10 \
        libpython3.10-dev \
        perl \
        perl-modules-5.34 \
        curl \
        ca-certificates \
        git \
        # --- OpenROAD runtime dependencies ---
        tcl \
        libtcl8.6 \
        libreadline8 \
        libgomp1 \
        libffi7 \
        libomp5 \
        libqt5core5a \
        libqt5gui5 \
        libqt5widgets5 \
        libqt5svg5 \
        libtbb2 \
        libspdlog1 \
    && rm -rf /var/lib/apt/lists/*

# cocotb's GPI loads libpython at runtime; expose the shared library path so
# `libpython3.10.so` is resolvable during simulation.
ENV LD_LIBRARY_PATH=/usr/lib/x86_64-linux-gnu:/usr/lib

# Copy the prebuilt OpenROAD install tree from the ORFS stage and put its bin
# directory on PATH. ORFS installs tools under /OpenROAD-flow-scripts/tools/install.
COPY --from=openroad /OpenROAD-flow-scripts/tools/install/OpenROAD /opt/OpenROAD
ENV PATH="/opt/OpenROAD/bin:${PATH}" \
    OPENROAD_HOME=/opt/OpenROAD

WORKDIR /app

# Install Python dependencies first so this layer is cached across source edits.
# (Includes gdstk for GDS->mesh conversion and volare for the sky130 PDK.)
COPY requirements.txt /app/requirements.txt
RUN pip3 install --no-cache-dir -r /app/requirements.txt

# Copy the backend source (flat import layout: uvicorn runs `main:app` from /app).
COPY . /app

# Bundle the sky130 high-density typical-corner liberty file for real
# standard-cell synthesis. The download is best-effort: if the URL is
# unreachable the build still succeeds and synthesis.py falls back to the
# generic, setup-free flow.
RUN mkdir -p /app/pdk \
    && (curl -fsSL -o /app/pdk/sky130_fd_sc_hd__tt_025C_1v80.lib \
        https://raw.githubusercontent.com/google/skywater-pdk-libs-sky130_fd_sc_hd/master/timing/sky130_fd_sc_hd__tt_025C_1v80.lib \
        || echo "WARNING: sky130 liberty download failed; synthesis will use generic gates")
ENV SKY130_LIBERTY=/app/pdk/sky130_fd_sc_hd__tt_025C_1v80.lib

# Install the full sky130 PDK (standard-cell LEF/GDS + liberty) via volare into
# PDK_ROOT. tools/layout.py discovers files under
# $PDK_ROOT/sky130A/libs.ref/sky130_fd_sc_hd. We pin to the latest published
# build returned by `volare ls-remote`. This is a large download; it is
# best-effort so the image still builds if the network is unavailable — in that
# case run_layout() returns a clear "PDK not found" error rather than hanging.
ENV PDK_ROOT=/app/pdk-sky130
RUN mkdir -p "${PDK_ROOT}" \
    && ( VERSION="$(volare ls-remote --pdk sky130 2>/dev/null | head -n 1)" \
         && echo "Enabling sky130 PDK version: ${VERSION}" \
         && volare enable --pdk sky130 --pdk-root "${PDK_ROOT}" "${VERSION}" ) \
       || echo "WARNING: sky130 PDK install via volare failed; run_layout will report a missing-PDK error"

# Backend listens on 8080.
EXPOSE 8080

# Run the FastAPI app via uvicorn bound to all interfaces. No heavy startup work,
# so the app responds well within 30 seconds of container start.
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8080"]
