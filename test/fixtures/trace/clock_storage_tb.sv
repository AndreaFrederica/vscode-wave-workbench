`timescale 1ns/1ns
module storage_dut(input clk_a, clk_b, sel, input [7:0] d,
    output logic [7:0] partial, output logic [3:0] full_q,
    output logic [0:4] held
`ifdef MATRIX_STORAGE
    , output logic [1:0][3:0] matrix_q
`endif
`ifdef DYNAMIC_STORAGE
    , output logic [7:0] dyn_q, output logic [0:9] part_q
`endif
);
  always @(posedge clk_a) begin
    full_q <= d[3:0];
    partial[7:5] <= d[7:5];
    if (sel) partial[6:4] <= d[6:4];
  end
  always @(posedge clk_b)
    partial[2:1] <= d[2:1];
`ifdef MATRIX_STORAGE
  always @(posedge clk_b)
`ifdef MATRIX_PART_STORAGE
`ifdef MATRIX_SPILL_STORAGE
    matrix_q[d[0]][d[2:1] +: 2] <= 2'b10;
`else
    matrix_q[d[0]][d[2:1] +: 2] <= d[4:3];
`endif
`else
    matrix_q[d[0]][d[2:1]] <= d[3];
`endif
`endif
  always_latch
    if (clk_a) held[1:3] <= d[2:0];
`ifdef DYNAMIC_STORAGE
  always @(posedge clk_b) begin
`ifdef SIGNED_STORAGE
    dyn_q[$unsigned(d[1:0])] <= d[4];
`else
    dyn_q[d[1:0]] <= d[4];
`endif
    dyn_q[2] <= d[5];
    dyn_q[6] <= d[6];
  end
  always_latch
`ifdef SIGNED_STORAGE
    if (clk_a) part_q[$signed(d[2:0]) -: 2] <= d[1:0];
`else
    if (clk_a) part_q[(d[2:0] + 4'd1) +: 2] <= d[1:0];
`endif
`endif
endmodule

module clock_storage_tb;
  bit clk_a, clk_b, sel;
  bit [7:0] d;
  wire [7:0] partial;
  wire [3:0] full_q;
  wire [0:4] held;
`ifdef MATRIX_STORAGE
  wire [1:0][3:0] matrix_q;
`endif
`ifdef DYNAMIC_STORAGE
  wire [7:0] dyn_q;
  wire [0:9] part_q;
`endif
  storage_dut dut(.*);
  always #2 clk_a = ~clk_a;
  always #3 clk_b = ~clk_b;
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_storage_tb);
`ifdef MATRIX_SPILL_STORAGE
    #1 d = 8'h06;
`else
    #1 d = 8'hA5;
`endif
    #4 sel = 1;
    #4 d = 8'h5A;
    #15 $finish;
  end
endmodule
