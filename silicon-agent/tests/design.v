// Simple 4-bit ALU for testing all tools
// Fixed: explicit zero-extension for AND/OR to avoid width mismatch warnings
/* verilator lint_off DECLFILENAME */
module alu (
    input  wire        clk,
    input  wire        reset,
    input  wire [3:0]  a,
    input  wire [3:0]  b,
    input  wire [1:0]  op,
    output reg  [4:0]  result,
    output wire        zero_flag
);

    always @(posedge clk or posedge reset) begin
        if (reset) begin
            result <= 5'b0;
        end else begin
            case (op)
                2'b00: result <= {1'b0, a} + {1'b0, b};   // ADD (zero-extend to 5 bits)
                2'b01: result <= {1'b0, a} - {1'b0, b};   // SUB (zero-extend to 5 bits)
                2'b10: result <= {1'b0, a & b};            // AND (zero-extend result)
                2'b11: result <= {1'b0, a | b};            // OR  (zero-extend result)
                default: result <= 5'b0;
            endcase
        end
    end

    assign zero_flag = (result == 5'b0);

endmodule
