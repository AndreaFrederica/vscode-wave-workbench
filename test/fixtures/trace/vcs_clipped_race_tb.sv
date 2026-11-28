`timescale 1ns/1ns
module clipped_race_dut(
  input logic a, b, c,
  input logic signed [3:0] first, second,
  input logic [2:0] av, bv,
  output logic [7:0] q, two
);
  always @(posedge a) begin
    q[first +: 3] <= av;
    two[first +: 3] <= av;
  end
  always @(posedge b) begin
    q[1:0] <= bv[1:0];
    two[second +: 3] <= bv;
  end
  always @(posedge c) begin
    q[7:6] <= 2'b01;
    two[7:6] <= 2'b01;
  end
endmodule
module clipped_race_tb;
  bit a, b, c;
  logic signed [3:0] first = -1, second = -2;
  logic [2:0] av = 3'b110, bv = 3'b101;
  wire [7:0] q, two;
  clipped_race_dut dut(.*);
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, clipped_race_tb);
    #2 a = 1;
    #0 b = 1;
    #0 c = 1;
    #1 {a, b, c} = 0;
    av = 3'b011;
    bv = 3'b100;
    #1 b = 1;
    #0 a = 1;
    #0 c = 1;
    #1 {a, b, c} = 0;
    bv = 3'b111;
    second = -1;
    #1 a = 1;
    #0 b = 1;
    #1 {a, b, c} = 0;
    bv = 3'b100;
    #1 a = 1;
    #0 b = 1;
    #1 $finish;
  end
endmodule
