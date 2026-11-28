// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module parallel_dut (clk_a, clk_b, data_i, sel_i, captured);
input clk_a, clk_b, data_i, sel_i;
output captured;
wire launch_q, slow, slow_end, merged;
FD1 launch (.CP(clk_a), .D(data_i), .Q(launch_q));
AN2 branch (.A(launch_q), .B(sel_i), .Z(slow));
IV delayed (.A(slow), .Z(slow_end));
EO join_branches (.A(launch_q), .B(slow_end), .Z(merged));
FD1 capture (.CP(clk_b), .D(merged), .Q(captured));
endmodule

module FD1(input CP, D, output reg Q, output QN);
  always @(posedge CP) Q <= D;
  assign QN = ~Q;
endmodule

module AN2(input A, B, output Z);
  assign Z = A & B;
endmodule

module IV(input A, output Z);
  assign Z = ~A;
endmodule

module EO(input A, B, output Z);
  assign Z = A ^ B;
endmodule

module gate_pin_tb;
  timeunit 1ns;
  timeprecision 1ns;
  bit clk_a, clk_b, data_i, sel_i;
  wire captured;
  parallel_dut dut(.*);
  always #2 clk_a = !clk_a;
  always #3 clk_b = !clk_b;
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, gate_pin_tb);
    #1 data_i = 1;
    #11 sel_i = 1;
    #15 $finish;
  end
endmodule
