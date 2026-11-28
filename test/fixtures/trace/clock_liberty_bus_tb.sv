`timescale 1ns/1ns
module BANK3(input CK, input [0:2] D, output reg [5:3] Q, output [5:3] QN);
`ifndef STUB
  always @(posedge CK) Q <= D;
  assign QN = ~Q;
`endif
endmodule

module bus_dut(input clk_a, clk_b, input [2:0] data_i, output [5:3] q);
  wire [11:6] transfer;
  wire [5:3] unused_q;
  wire [5:3] unused_qn;
  BANK3 launch(.CK(clk_a), .D(data_i), .Q(unused_q), .QN(transfer[9:7]));
  BANK3 capture(.CK(clk_b), .D(transfer[9:7]), .Q(q), .QN(unused_qn));
endmodule

module clock_liberty_bus_tb;
  bit clk_a, clk_b;
  bit [2:0] data_i;
  wire [5:3] q;
  bus_dut dut(.*);
  always #2 clk_a = !clk_a;
  always #3 clk_b = !clk_b;
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_liberty_bus_tb);
    #1 data_i = 3'b100;
    #4 data_i = 3'b010;
    #4 data_i = 3'b001;
    #18 $finish;
  end
endmodule
