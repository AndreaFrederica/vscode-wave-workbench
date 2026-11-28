`timescale 1ns/1ns
module nested_bounds_dut #(
  parameter int FIRST = 2,
  parameter int LAST = 0
)(
  input logic clk, row, choose_left,
  input logic [0:1][3:0] left_q, right_q,
  input logic [3:0] mask,
  output logic [4:0] combo, checked_q, sampled_q
);
  assign combo = {1'b1,
      (choose_left ? left_q[row][FIRST:LAST] : right_q[row][FIRST:LAST]) ^ mask[FIRST:LAST],
      1'b0};
  always @(posedge clk) sampled_q <= {1'b1,
      (choose_left ? left_q[row][FIRST:LAST] : right_q[row][FIRST:LAST]) ^ mask[FIRST:LAST],
      1'b0};
  always_comb begin
    if ((left_q[row][FIRST:LAST] ^ right_q[row][FIRST:LAST]) != 0)
      checked_q = combo;
    else
      checked_q = '0;
  end
endmodule
module nested_bounds_tb;
  bit clk, row, choose_left;
  logic [0:1][3:0] left_q, right_q;
  logic [3:0] mask;
  wire [4:0] combo, checked_q, sampled_q, other_combo, other_checked, other_sampled;
  nested_bounds_dut dut(.*);
  nested_bounds_dut #(.FIRST(3), .LAST(2)) other(
    .clk(clk), .row(row), .choose_left(choose_left), .left_q(left_q), .right_q(right_q),
    .mask(mask), .combo(other_combo), .checked_q(other_checked), .sampled_q(other_sampled)
  );
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, nested_bounds_tb);
    left_q = 8'hA6;
    right_q = 8'h35;
    mask = 4'h9;
    #1 clk = 1;
    #1 begin clk = 0; choose_left = 1; end
    #1 clk = 1;
    #1 begin clk = 0; row = 1; end
    #1 clk = 1;
    #1 begin clk = 0; right_q = 8'h36; end
    #2 mask = 4'h6;
    #1 clk = 1;
    #2 $finish;
  end
endmodule
