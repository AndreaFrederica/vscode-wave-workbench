`timescale 1ns/1ns
module zero_width_dut(
  input logic clk,
  input logic [1:0] row,
  input logic [7:0] data,
  output logic [0:1][3:0][3:0] fixed_q, indexed_q, reverse_q,
  output logic [0:1][0:3][3:0] ascending_q
);
  always @(posedge clk) fixed_q[row][2:1] <= data;
  always @(posedge clk) indexed_q[row][1 +: 2] <= data;
  always @(posedge clk) reverse_q[row][2 -: 2] = data;
  always @(posedge clk) ascending_q[row][1:2] = data;
endmodule
module zero_width_tb;
  bit clk;
  logic [1:0] row;
  logic [7:0] data;
  wire [0:1][3:0][3:0] fixed_q, indexed_q, reverse_q;
  wire [0:1][0:3][3:0] ascending_q;
  zero_width_dut dut(.*);

  task automatic pulse(logic [1:0] r, logic [7:0] d);
    row = r;
    data = d;
    #1 clk = 1;
    #1 clk = 0;
  endtask

  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, zero_width_tb);
    pulse(0, 8'h53);
    pulse(0, 8'haf);
    pulse(1, 8'hc9);
    data = 8'h1b;
    #1 row = 0;
    #0 row = 1;
    #0 clk = 1;
    #1 clk = 0;
    pulse(2'bx, 8'hfe);
    pulse(2, 8'h56);
    $finish;
  end
endmodule
