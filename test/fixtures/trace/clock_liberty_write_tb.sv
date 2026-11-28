`timescale 1ns/1ns
module BANK3(input CK, input [0:2] D, output reg [5:3] Q, output [5:3] QN);
`ifndef STUB
  always @(posedge CK) Q <= D;
  assign QN = ~Q;
`endif
endmodule

module write_dut(
  input clk_a, clk_b, choose_i, input [2:0] data_i,
  output [5:3] single_q, ascending_q, descending_q
);
  wire [2:0] launch_data;
  logic [2:0] single_write, descending_write;
  logic [0:2] ascending_write;
  logic choose_q;
  always @(posedge clk_a) choose_q <= choose_i;

  BANK3 launch(.CK(clk_a), .D(data_i), .Q(launch_data), .QN());
  always_comb begin
    single_write = '0;
    single_write[choose_q] = launch_data[2];
    ascending_write = '0;
    ascending_write[choose_q +: 2] = launch_data[2:1];
    descending_write = '0;
    descending_write[choose_q -: 2] = launch_data[1:0];
  end
  BANK3 capture_single(.CK(clk_b), .D(single_write), .Q(single_q), .QN());
  BANK3 capture_ascending(.CK(clk_b), .D(ascending_write), .Q(ascending_q), .QN());
  BANK3 capture_descending(.CK(clk_b), .D(descending_write), .Q(descending_q), .QN());
endmodule

module clock_liberty_write_tb;
  bit clk_a, clk_b, choose_i;
  bit [2:0] data_i;
  wire [5:3] single_q, ascending_q, descending_q;
  write_dut dut(.*);
  always #2 clk_a = !clk_a;
  always #3 clk_b = !clk_b;
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_liberty_write_tb);
    #1 data_i = 3'b111;
    #4 choose_i = 1;
    #4 data_i = 3'b010;
    #4 choose_i = 0;
    #14 $finish;
  end
endmodule
