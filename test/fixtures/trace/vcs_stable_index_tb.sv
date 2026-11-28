`timescale 1ns/1ns
module stable_index_dut(
  input logic clk,
  input logic [1:0] address,
  input logic shift,
  input logic [1:0] data,
  output logic [1:0][3:0] q
);
  always @(posedge clk) q[address >> shift][2:1] <= data;
endmodule
module stable_index_tb;
  bit clk, shift;
  logic [1:0] address, data;
  wire [1:0][3:0] q;
  stable_index_dut dut(.*);
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, stable_index_tb);
    address = 2; shift = 1; data = 1;
    #1 clk = 1;
    #1 begin clk = 0; data = 2; end
    #1 clk = 1;
    #1 begin clk = 0; data = 3; end
    #1 address = 0;
    #0 clk = 1;
    #1 begin clk = 0; data = 1; end
    #1 address = 2;
    #0 address = 0;
    #0 clk = 1;
    #1 begin clk = 0; data = 2; end
    #1 clk = 1;
    #1 $finish;
  end
endmodule
