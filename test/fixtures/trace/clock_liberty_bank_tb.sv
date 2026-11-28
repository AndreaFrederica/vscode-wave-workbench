`timescale 1ns/1ns
module FD1(input CP, D, output reg Q);
`ifndef STUB
  always @(posedge CP) Q <= D;
`endif
endmodule

module DFFPAIR(input CK0, CK1, D0, D1, output reg Q0, Q1, output Q1N);
`ifndef STUB
  always @(posedge CK0) Q0 <= D0;
  always @(negedge CK1) Q1 <= D1;
  assign Q1N = ~Q1;
`endif
endmodule

module LD1X4(input G, D0, D1, D2, D3, output reg Q0, Q1, Q2, Q3);
`ifndef STUB
  always @* if (G) begin Q0 <= D0; Q1 <= D1; Q2 <= D2; Q3 <= D3; end
`endif
endmodule

module bank_dut(input clk_a, clk_b, clk_c, input [3:0] data_i, output [3:0] q);
  wire data0, data1, data2, data3;
  FD1 launch0 (.CP(clk_a), .D(data_i[0]), .Q(data0));
  FD1 launch1 (.CP(clk_a), .D(data_i[1]), .Q(data1));
  DFFPAIR pair (.CK0(clk_a), .CK1(clk_c), .D0(data_i[2]), .D1(data_i[3]), .Q0(data2), .Q1(data3), .Q1N());
  LD1X4 capture (.G(clk_b), .D0(data0), .D1(data1), .D2(data2), .D3(data3), .Q0(q[0]), .Q1(q[1]), .Q2(q[2]), .Q3(q[3]));
endmodule

module bank_tb;
  bit clk_a, clk_b, clk_c;
  bit [3:0] data_i;
  wire [3:0] q;
  bank_dut dut(.*);
  always #2 clk_a = !clk_a;
  always #3 clk_b = !clk_b;
  always #4 clk_c = !clk_c;
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, bank_tb);
    #1 data_i = 4'b1010;
    #8 data_i = 4'b0101;
    #15 $finish;
  end
endmodule
