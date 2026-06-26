FROM ubuntu:22.04

# Prevent interactive prompts during install
ENV DEBIAN_FRONTEND=noninteractive

# Install system packages: Yosys, Verilator, Icarus Verilog, Python
RUN apt-get update && apt-get install -y \
    python3 python3-pip python3-venv \
    yosys \
    verilator \
    iverilog \
    curl \
    ca-certificates \
    gnupg \
    && rm -rf /var/lib/apt/lists/*

# Install Node.js 18 (Ubuntu 22.04 ships v12 which is too old for our npm packages)
RUN curl -fsSL https://deb.nodesource.com/setup_18.x | bash - \
    && apt-get install -y nodejs \
    && rm -rf /var/lib/apt/lists/*

# Set NODE_PATH so globally installed npm modules can be required
ENV NODE_PATH=/usr/lib/node_modules

# Install Python packages
RUN pip3 install --no-cache-dir \
    fastapi \
    uvicorn[standard] \
    websockets \
    openai \
    cocotb \
    gdspy \
    pydantic

# Install Node.js packages globally
RUN npm install -g netlistsvg yosys2digitaljs

# Set working directory
WORKDIR /app

# Copy test files
COPY tests/ /app/tests/

# Default command
CMD ["bash"]
