`timescale 1ns/1ns
module dynamic_outer_dut(
  input logic clk, row,
  input logic signed [3:0] slot,
  input logic [7:0] data,
  output logic [3:0][3:0] q,
  output logic [0:1][3:0][3:0] nested_q
);
  always @(posedge clk) q[slot +: 2] <= data;
  always @(posedge clk) nested_q[row][slot +: 2] = data;
endmodule
module dynamic_outer_tb;
  bit clk, row;
  logic signed [3:0] slot;
  logic [7:0] data;
  wire [3:0][3:0] q;
  wire [0:1][3:0][3:0] nested_q;
  dynamic_outer_dut dut(.*);
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, dynamic_outer_tb);
    slot = 0;
    data = 8'h53;
    #1 clk = 1;
    #1 begin clk = 0; slot = 1; data = 8'haf; end
    #1 clk = 1;
    #1 begin clk = 0; row = 1; data = 8'hc9; end
    #1 slot = 2;
    #0 clk = 1;
    #1 begin clk = 0; data = 8'h1b; end
    #1 slot = 1;
    #0 slot = 2;
    #0 clk = 1;
    #1 begin clk = 0; slot = 4'bxxx1; data = 8'hfe; end
    #1 clk = 1;
    #1 begin clk = 0; slot = 3; data = 8'h56; end
    #1 clk = 1;
    #1 $finish;
  end
endmodule
