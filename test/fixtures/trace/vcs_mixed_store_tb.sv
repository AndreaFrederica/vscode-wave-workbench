`timescale 1ns/1ns
module mixed_store_dut(
  input logic a, b, c,
  input logic signed [3:0] first, second,
  input logic [2:0] av, bv,
  input logic high_bit,
  output logic [7:0] q
);
  always @(posedge a)
    q[first +: 3] <= av;
  always @(posedge b)
    q[second -: 3] = bv;
  always @(posedge c)
    q[7] <= high_bit;
endmodule

module mixed_store_tb;
  bit a, b, c, high_bit;
  logic signed [3:0] first = -1, second = 0;
  logic [2:0] av = 3'b001, bv = 3'b100;
  wire [7:0] q;
  mixed_store_dut dut(.*);
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, mixed_store_tb);
    #2 a = 1;
    #0 b = 1;
    #0 c = 1;
    #1 {a, b, c} = 0;
    #1 b = 1;
    #0 a = 1;
    #1 {a, b, c} = 0;
    bv = 3'b000;
`ifdef NBA_FIRST_RACE
    #1 a = 1;
    #0 b = 1;
`else
    #1 b = 1;
    #0 a = 1;
`endif
    #1 {a, b, c} = 0;
    bv = 3'b100;
    high_bit = 1;
    #1 a = 1;
    #0 b = 1;
    #0 c = 1;
    #1 {a, b, c} = 0;
    high_bit = 0;
    #1 c = 1;
    #1 $finish;
  end
endmodule
