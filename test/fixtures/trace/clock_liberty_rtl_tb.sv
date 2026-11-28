`timescale 1ns/1ns
module BANK3(input CK, input [0:2] D, output reg [5:3] Q, output [5:3] QN);
`ifndef STUB
  always @(posedge CK) Q <= D;
  assign QN = ~Q;
`endif
endmodule

module rtl_dut(
  input clk_a, clk_b, choose_i, input [2:0] data_i, output [5:3] q
);
  wire [9:7] launch_data;
  wire [0:2] reordered, route;
  wire [5:3] unused_q, unused_qn;
  logic choose_q;
  always @(posedge clk_a) choose_q <= choose_i;

  BANK3 launch(.CK(clk_a), .D(data_i), .Q(unused_q), .QN(launch_data));
  assign reordered[0:1] = {launch_data[7], launch_data[9]};
  assign reordered[2] = launch_data[8];
  assign route = choose_q ? (reordered ^ 3'b001)
                          : {reordered[0], reordered[2], reordered[1]};
  BANK3 capture(.CK(clk_b), .D(route), .Q(q), .QN(unused_qn));
endmodule

module clock_liberty_rtl_tb;
  bit clk_a, clk_b, choose_i;
  bit [2:0] data_i;
  wire [5:3] q;
  rtl_dut dut(.*);
  always #2 clk_a = !clk_a;
  always #3 clk_b = !clk_b;
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_liberty_rtl_tb);
    #1 data_i = 3'b100;
    #4 data_i = 3'b010;
    choose_i = 1;
    #4 data_i = 3'b001;
    #4 choose_i = 0;
    #14 $finish;
  end
endmodule
