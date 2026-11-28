`timescale 1ns/1ns
module BANK3(input CK, input [0:2] D, output reg signed [5:3] Q, output [5:3] QN);
`ifndef STUB
  always @(posedge CK) Q <= D;
  assign QN = ~Q;
`endif
endmodule

module width_dut(
  input clk_a, clk_b, input [2:0] data_i,
  output [5:3] zero_q, sign_q, slice_q, truncate_q, wide_q
);
  wire [1:0] narrow;
  wire signed [1:0] signed_narrow;
  wire [4:0] wide;
  BANK3 launch(.CK(clk_a), .D(data_i), .Q(narrow), .QN());
  BANK3 launch_wide(.CK(clk_a), .D(data_i), .Q(wide), .QN());
  assign signed_narrow = narrow;
  BANK3 capture_zero(.CK(clk_b), .D(narrow), .Q(zero_q), .QN());
  BANK3 capture_sign(.CK(clk_b), .D(signed_narrow), .Q(sign_q), .QN());
  BANK3 capture_slice(.CK(clk_b), .D(signed_narrow[1:0]), .Q(slice_q), .QN());
`ifdef UNRESOLVED_PORT
  BANK3 capture_unresolved(.CK(clk_b), .D(signed_narrow / data_i), .Q(), .QN());
`endif
  BANK3 capture_truncate(.CK(clk_b), .D(wide), .Q(truncate_q), .QN());
  BANK3 capture_wide(.CK(clk_b), .D(wide[4:2]), .Q(wide_q), .QN());
endmodule

module clock_liberty_port_width_tb;
  bit clk_a, clk_b;
  bit [2:0] data_i;
  wire [5:3] zero_q, sign_q, slice_q, truncate_q, wide_q;
  width_dut dut(.*);
  always #2 clk_a = !clk_a;
  always #3 clk_b = !clk_b;
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_liberty_port_width_tb);
    #1 data_i = 3'b101;
    #4 data_i = 3'b011;
    #4 data_i = 3'b110;
    #18 $finish;
  end
endmodule
