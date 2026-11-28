`timescale 1ns/1ns
module overlapping_index_dut(
  input logic clk, row, shift,
  input logic [1:0] address, data,
  output logic [0:1][3:0] q = 8'h05
);
  always @(posedge clk) q[row][(address >> shift) +: 2] <= data;
endmodule
module overlapping_index_tb;
  logic clk = 0, row = 1, shift = 1;
  logic [1:0] address = 0, data = 1;
  wire [0:1][3:0] q;
  overlapping_index_dut dut(.*);
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, overlapping_index_tb);
    #1 clk = 1;
    #1 clk = 0;
    #2 data = 3;
    #1 address = 2;
    #0 clk = 1;
    #1 $finish;
  end
endmodule
