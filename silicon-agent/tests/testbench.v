// Comprehensive testbench for the ALU — edge cases, overflow, underflow, random
`timescale 1ns/1ps

module tb_alu;
    reg        clk;
    reg        reset;
    reg  [3:0] a, b;
    reg  [1:0] op;
    wire [4:0] result;
    wire       zero_flag;

    integer pass_count;
    integer fail_count;
    integer i;
    reg [3:0] rand_a, rand_b;
    reg [1:0] rand_op;
    reg [4:0] expected;

    // Instantiate the DUT
    alu dut (
        .clk(clk),
        .reset(reset),
        .a(a),
        .b(b),
        .op(op),
        .result(result),
        .zero_flag(zero_flag)
    );

    // Clock generation: 100MHz (10ns period)
    initial clk = 0;
    always #5 clk = ~clk;

    // VCD dump for waveform viewing
    initial begin
        $dumpfile("alu_waves.vcd");
        $dumpvars(0, tb_alu);
    end

    // Task to check result
    task check;
        input [4:0] exp;
        input [63:0] test_name; // 8 chars max
        begin
            if (result !== exp) begin
                $display("FAIL [%0s]: a=%0d b=%0d op=%0b result=%0d expected=%0d", 
                         test_name, a, b, op, result, exp);
                fail_count = fail_count + 1;
            end else begin
                pass_count = pass_count + 1;
            end
        end
    endtask

    // Main test stimulus
    initial begin
        pass_count = 0;
        fail_count = 0;

        // ===== RESET TEST =====
        $display("--- Reset Tests ---");
        reset = 1; a = 4'd15; b = 4'd15; op = 2'b00;
        #20;
        if (result !== 5'd0) begin
            $display("FAIL: Reset did not clear result");
            fail_count = fail_count + 1;
        end else begin
            pass_count = pass_count + 1;
        end

        reset = 0;
        @(posedge clk);
        #1;

        // ===== ADD TESTS =====
        $display("--- ADD Tests ---");

        // Basic addition
        a = 4'd0; b = 4'd0; op = 2'b00; @(posedge clk); #1;
        check(5'd0, "ADD_0+0");

        a = 4'd1; b = 4'd1; op = 2'b00; @(posedge clk); #1;
        check(5'd2, "ADD_1+1");

        a = 4'd5; b = 4'd3; op = 2'b00; @(posedge clk); #1;
        check(5'd8, "ADD_5+3");

        a = 4'd7; b = 4'd8; op = 2'b00; @(posedge clk); #1;
        check(5'd15, "ADD_7+8");

        // Overflow: max + max = 15 + 15 = 30 (fits in 5 bits)
        a = 4'd15; b = 4'd15; op = 2'b00; @(posedge clk); #1;
        check(5'd30, "ADD_MAX");

        // Overflow: 15 + 1 = 16
        a = 4'd15; b = 4'd1; op = 2'b00; @(posedge clk); #1;
        check(5'd16, "ADD_OVF");

        // ===== SUB TESTS =====
        $display("--- SUB Tests ---");

        // Basic subtraction
        a = 4'd5; b = 4'd3; op = 2'b01; @(posedge clk); #1;
        check(5'd2, "SUB_5-3");

        a = 4'd7; b = 4'd2; op = 2'b01; @(posedge clk); #1;
        check(5'd5, "SUB_7-2");

        a = 4'd0; b = 4'd0; op = 2'b01; @(posedge clk); #1;
        check(5'd0, "SUB_0-0");

        a = 4'd15; b = 4'd15; op = 2'b01; @(posedge clk); #1;
        check(5'd0, "SUB_EQ");

        // Underflow: 0 - 1 (wraps in 5-bit two's complement = 31)
        a = 4'd0; b = 4'd1; op = 2'b01; @(posedge clk); #1;
        check(5'd31, "SUB_UNF");

        // 3 - 7 = -4 in two's complement 5-bit = 28
        a = 4'd3; b = 4'd7; op = 2'b01; @(posedge clk); #1;
        check(5'd28, "SUB_NEG");

        // ===== AND TESTS =====
        $display("--- AND Tests ---");

        a = 4'b1111; b = 4'b1111; op = 2'b10; @(posedge clk); #1;
        check(5'd15, "AND_ALL");

        a = 4'b0000; b = 4'b1111; op = 2'b10; @(posedge clk); #1;
        check(5'd0, "AND_ZER");

        a = 4'b1010; b = 4'b0101; op = 2'b10; @(posedge clk); #1;
        check(5'd0, "AND_ALT");

        a = 4'b1100; b = 4'b1010; op = 2'b10; @(posedge clk); #1;
        check(5'd8, "AND_MIX");

        a = 4'b0110; b = 4'b0110; op = 2'b10; @(posedge clk); #1;
        check(5'd6, "AND_SAM");

        // ===== OR TESTS =====
        $display("--- OR Tests ---");

        a = 4'b0000; b = 4'b0000; op = 2'b11; @(posedge clk); #1;
        check(5'd0, "OR_ZERO");

        a = 4'b1111; b = 4'b0000; op = 2'b11; @(posedge clk); #1;
        check(5'd15, "OR_FULL");

        a = 4'b1010; b = 4'b0101; op = 2'b11; @(posedge clk); #1;
        check(5'd15, "OR_ALT");

        a = 4'b1100; b = 4'b1010; op = 2'b11; @(posedge clk); #1;
        check(5'd14, "OR_MIX");

        a = 4'b0001; b = 4'b1000; op = 2'b11; @(posedge clk); #1;
        check(5'd9, "OR_ENDS");

        // ===== ZERO FLAG TESTS =====
        $display("--- Zero Flag Tests ---");

        a = 4'd0; b = 4'd0; op = 2'b00; @(posedge clk); #1;
        if (zero_flag !== 1'b1) begin
            $display("FAIL: zero_flag not set for 0+0");
            fail_count = fail_count + 1;
        end else pass_count = pass_count + 1;

        a = 4'd1; b = 4'd0; op = 2'b00; @(posedge clk); #1;
        if (zero_flag !== 1'b0) begin
            $display("FAIL: zero_flag incorrectly set for 1+0");
            fail_count = fail_count + 1;
        end else pass_count = pass_count + 1;

        a = 4'd5; b = 4'd5; op = 2'b01; @(posedge clk); #1;
        if (zero_flag !== 1'b1) begin
            $display("FAIL: zero_flag not set for 5-5");
            fail_count = fail_count + 1;
        end else pass_count = pass_count + 1;

        // ===== RANDOM TESTS (50 iterations) =====
        $display("--- Random Tests (50 iterations) ---");
        for (i = 0; i < 50; i = i + 1) begin
            rand_a = $random;
            rand_b = $random;
            rand_op = $random;
            a = rand_a[3:0];
            b = rand_b[3:0];
            op = rand_op[1:0];
            @(posedge clk); #1;

            case (op)
                2'b00: expected = {1'b0, a} + {1'b0, b};
                2'b01: expected = {1'b0, a} - {1'b0, b};
                2'b10: expected = {1'b0, a & b};
                2'b11: expected = {1'b0, a | b};
            endcase

            if (result !== expected) begin
                $display("FAIL [RAND_%0d]: a=%0d b=%0d op=%0b result=%0d expected=%0d",
                         i, a, b, op, result, expected);
                fail_count = fail_count + 1;
            end else begin
                pass_count = pass_count + 1;
            end
        end

        // ===== SUMMARY =====
        $display("");
        $display("============================================");
        $display("  TESTBENCH RESULTS: %0d passed, %0d failed", pass_count, fail_count);
        $display("============================================");
        if (fail_count == 0)
            $display("  ALL TESTS PASSED");
        else
            $display("  SOME TESTS FAILED");
        
        #10;
        $finish;
    end

endmodule
