# Silicon Agent

Silicon Agent turns a plain-English hardware request into a verified, synthesized
digital circuit. Describe a design (for example, "a 4-bit ripple-carry adder with
carry-out") and the agent writes the Verilog, builds a testbench, simulates it,
synthesizes it to standard-cell gates, and renders the physical layout.

## What it does

The agent runs an LLM-driven loop over a real open-source EDA toolchain:

- **RTL generation** — authors synthesizable Verilog into a structured `rtl/` and `tb/` project.
- **Lint** — checks the design with Verilator.
- **Verification** — generates a cocotb testbench (directed, boundary, and reset tests) and runs it on Icarus Verilog.
- **Synthesis** — maps the design with Yosys and reports cell count and critical-path timing.
- **Layout** — performs place-and-route with OpenROAD on the SkyWater sky130 PDK and renders the result in 3D.

It investigates failures, classifies them (design, testbench, or toolchain), and
fixes the design rather than weakening the tests.

## Architecture

- **Backend** (`backend/`) — FastAPI app exposing a WebSocket agent loop and REST
  endpoints, EDA tool wrappers, a GMI Models-as-a-Service client, and the agent
  orchestrator.
- **Frontend** (`frontend/`) — React + Vite + TypeScript IDE with a file tree,
  code panes, 2D schematic, and 3D layout viewer.

## Running locally

### Backend (Docker)

```bash
# Full image (includes OpenROAD + sky130 PDK for 3D layout)
docker build -f backend/Dockerfile -t silicon-agent backend
docker run -p 8080:8080 --env-file .env silicon-agent
```

Create a `.env` in the repo root (see `.env.example`) with your GMI credentials:

```
GMI_MAAS_BASE_URL=https://api.gmi-serving.com/v1
GMI_MAAS_API_KEY=<your-key>
GMI_MAAS_MODEL=deepseek-ai/DeepSeek-V4-Flash
```

### Frontend

```bash
cd frontend
npm install
cp .env.example .env
npm run dev
```

The app runs at http://localhost:5173 and connects to the backend on port 8080.

## Powered by

GMI Cloud Models-as-a-Service for inference, with Verilator, Icarus Verilog,
cocotb, Yosys, OpenROAD, and the SkyWater sky130 PDK for the hardware flow.
