`timescale 1ns/1ns
module packed_select_dut(
  input bit clk,
  input logic signed [2:0] row,
  input logic signed [2:0] col,
  input logic [3:0] d,
  output logic [0:1][3:0] dyn_q, slice_q, row_q, fixed_q, bit_q, outer_q
);
  always @(posedge clk) dyn_q[row][col] <= d[0];
  always @(posedge clk) slice_q[row][2:1] = d[1:0];
  always @(posedge clk) row_q[row] <= d;
  always @(posedge clk) fixed_q[1][2:1] <= d[1:0];
  always @(posedge clk) bit_q[1][2] <= d[0];
  always @(posedge clk) outer_q[0:1] <= {d, ~d};
endmodule
module packed_select_tb;
  bit clk;
  logic signed [2:0] row, col;
  logic [3:0] d;
  wire [0:1][3:0] dyn_q, slice_q, row_q, fixed_q, bit_q, outer_q;
  packed_select_dut dut(.*);
  task automatic sample(logic signed [2:0] r, c, logic [3:0] v);
    row = r;
    col = c;
    d = v;
    #1 clk = 1;
    #1 clk = 0;
  endtask
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, packed_select_tb);
    sample(0, 2, 4'b1100);
    sample(0, 2, 4'b0011);
    sample(1, 1, 4'b1000);
    sample(1, 1, 4'b0101);
    sample(1, -1, 4'b0010);
    sample(2, 1, 4'b1111);
    sample(3'bx, 1, 4'b1010);
    sample(0, 3'bx, 4'b0001);
    $finish;
  end
endmodule
