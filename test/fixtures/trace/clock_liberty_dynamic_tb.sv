`timescale 1ns/1ns
module BANK3(input CK, input [0:2] D, output reg [5:3] Q, output [5:3] QN);
`ifndef STUB
  always @(posedge CK) Q <= D;
  assign QN = ~Q;
`endif
endmodule

module dynamic_dut(
  input clk_a, clk_b, select_i, input [2:0] data_i,
  output [5:3] selected_q, shifted_q, arithmetic_q, descending_q
);
  wire signed [2:0] launch_data;
  wire [0:2] ascending_data;
  wire [2:0] selected, shifted, arithmetic, descending;
  logic select_q;
  always @(posedge clk_a) select_q <= select_i;

  BANK3 launch(.CK(clk_a), .D(data_i), .Q(launch_data), .QN());
  assign ascending_data = launch_data;
  assign selected = {launch_data[select_q], ascending_data[select_q +: 2]};
  assign shifted = launch_data << select_q;
  assign arithmetic = launch_data >>> select_q;
  assign descending = {1'b0, launch_data[select_q -: 2]};
  BANK3 capture_select(.CK(clk_b), .D(selected), .Q(selected_q), .QN());
  BANK3 capture_shift(.CK(clk_b), .D(shifted), .Q(shifted_q), .QN());
  BANK3 capture_arithmetic(.CK(clk_b), .D(arithmetic), .Q(arithmetic_q), .QN());
  BANK3 capture_descending(.CK(clk_b), .D(descending), .Q(descending_q), .QN());
endmodule

module clock_liberty_dynamic_tb;
  bit clk_a, clk_b, select_i;
  bit [2:0] data_i;
  wire [5:3] selected_q, shifted_q, arithmetic_q, descending_q;
  dynamic_dut dut(.*);
  always #2 clk_a = !clk_a;
  always #3 clk_b = !clk_b;
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_liberty_dynamic_tb);
    #1 data_i = 3'b101;
    #4 data_i = 3'b010;
    select_i = 1;
    #4 data_i = 3'b100;
    #4 select_i = 0;
    #14 $finish;
  end
endmodule
