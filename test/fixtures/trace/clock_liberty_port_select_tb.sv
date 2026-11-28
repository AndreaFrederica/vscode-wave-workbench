`timescale 1ns/1ns
module BANK3(input CK, input [0:2] D, output reg [5:3] Q, output [5:3] QN);
`ifndef STUB
  always @(posedge CK) Q <= D;
  assign QN = ~Q;
`endif
endmodule

`ifdef WIDE_OFFSET_OUTPUT
`define CHOOSE_WIDTH 5
`else
`define CHOOSE_WIDTH 1
`endif

module port_select_dut(
  input clk_a, clk_b, input [`CHOOSE_WIDTH-1:0] choose_i, input [2:0] data_i,
  output [5:3] bit_q, pair_q
);
  logic [`CHOOSE_WIDTH-1:0] choose_q;
  always @(posedge clk_a) choose_q <= choose_i;
`ifdef WIDE_OFFSET_OUTPUT
  wire [34:0] launch_data;
  BANK3 launch(.CK(clk_a), .D(data_i), .Q(launch_data[(choose_q + 6'd1) +: 3]), .QN());
  BANK3 capture_bit(.CK(clk_b), .D(launch_data[1:0]), .Q(bit_q), .QN());
  BANK3 capture_pair(.CK(clk_b), .D(launch_data[3:1]), .Q(pair_q), .QN());
`elsif OFFSET_OUTPUT
  wire [4:0] launch_data;
  BANK3 launch(.CK(clk_a), .D(data_i), .Q(launch_data[(choose_q + 2'd1) +: 3]), .QN());
  BANK3 capture_bit(.CK(clk_b), .D(launch_data[1:0]), .Q(bit_q), .QN());
  BANK3 capture_pair(.CK(clk_b), .D(launch_data[3:1]), .Q(pair_q), .QN());
`elsif DYNAMIC_OUTPUT
  wire [3:0] launch_data;
  BANK3 launch(.CK(clk_a), .D(data_i), .Q(launch_data[choose_q +: 3]), .QN());
  BANK3 capture_bit(.CK(clk_b), .D(launch_data[0]), .Q(bit_q), .QN());
  BANK3 capture_pair(.CK(clk_b), .D(launch_data[2:0]), .Q(pair_q), .QN());
`else
  wire [2:0] launch_data;
  BANK3 launch(.CK(clk_a), .D(data_i), .Q(launch_data), .QN());
  BANK3 capture_bit(.CK(clk_b), .D(launch_data[choose_q]), .Q(bit_q), .QN());
  BANK3 capture_pair(.CK(clk_b), .D(launch_data[choose_q +: 2]), .Q(pair_q), .QN());
`endif
endmodule

module clock_liberty_port_select_tb;
  bit clk_a, clk_b;
  bit [`CHOOSE_WIDTH-1:0] choose_i;
  bit [2:0] data_i;
  wire [5:3] bit_q, pair_q;
  port_select_dut dut(.*);
  always #2 clk_a = !clk_a;
  always #3 clk_b = !clk_b;
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_liberty_port_select_tb);
    #1 data_i = 3'b101;
    #4 choose_i = '1;
    #4 data_i = 3'b010;
    #4 choose_i = 0;
    #14 $finish;
  end
endmodule
`undef CHOOSE_WIDTH
