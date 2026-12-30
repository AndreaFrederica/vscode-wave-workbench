`timescale 1ns/1ns
module packed_concat_tb;
  logic [3:0] q;
  logic [0:1] p;
  logic r;
  logic [5:0] d;
  initial begin
    $dumpfile("live.vcd");
    $dumpvars(0, packed_concat_tb);
    q = 4'b0000;
    p = 2'b01;
    r = 1'b0;
    d = 6'b111001;
    #2;
    {p, q[2:0], r} <= d;
    #1 d = 6'b011010;
    #1;
    {q[3:2], {r, q[1:0]}} <= d[4:0];
    #1;
    {q[3:2], {r, q[1:0]}} <= d[4:0];
    #1 d = 6'b00xz00;
    #1;
    {p[0], q, p[1]} = d;
    #1 $finish;
  end
endmodule
