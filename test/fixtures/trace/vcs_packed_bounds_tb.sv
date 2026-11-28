`timescale 1ns/1ns
module packed_bounds_dut #(
  parameter int FIRST = 3,
  parameter int LAST = 1
)(
  input logic clk, row,
  input logic [2:0] d,
  output logic [0:1][5:0] q,
  output logic [0:1][0:5] asc,
  output logic [2:0] read_q
);
  always @(posedge clk) q[row][FIRST + 1 : LAST + 1] <= d;
  always @(posedge clk) asc[row][5 - FIRST : 5 - LAST] = d;
  assign read_q = q[row][FIRST + 1 : LAST + 1];
endmodule
module packed_bounds_tb;
  bit clk, row;
  logic [2:0] d;
  wire [0:1][5:0] q, other_q;
  wire [0:1][0:5] asc, other_asc;
  wire [2:0] read_q, other_read_q;
  packed_bounds_dut dut(.*);
  packed_bounds_dut #(.FIRST(1), .LAST(0)) other(
    .clk(clk), .row(row), .d(d), .q(other_q), .asc(other_asc), .read_q(other_read_q)
  );
  task automatic pulse(bit r, logic [2:0] data);
    row = r;
    d = data;
    #1 clk = 1;
    #1 clk = 0;
  endtask
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, packed_bounds_tb);
    pulse(0, 3'b010);
    pulse(0, 3'b101);
    pulse(1, 3'b110);
    pulse(1, 3'b001);
    $finish;
  end
endmodule
