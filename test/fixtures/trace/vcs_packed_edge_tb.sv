`timescale 1ns/1ns
module packed_edge_dut(
  input bit clk, row,
  input logic signed [3:0] idx,
  input logic [2:0] d,
  output logic [1:0][3:0] up_q,
  output logic [1:0][3:0] down_q,
  output logic [1:0][3:0] blocking_q,
  output logic [7:0] scalar_q
);
  always @(posedge clk) up_q[row][idx +: 3] <= d;
  always @(posedge clk) down_q[row][idx -: 3] <= d;
  always @(posedge clk) blocking_q[row][idx -: 3] = d;
  always @(posedge clk) scalar_q[idx +: 3] <= d;
endmodule
module packed_edge_tb;
  bit clk, row;
  logic signed [3:0] idx;
  logic [2:0] d;
  wire [1:0][3:0] up_q, down_q, blocking_q;
  wire [7:0] scalar_q;
  packed_edge_dut dut(.*);
  task automatic sample(bit r, logic signed [3:0] i, logic [2:0] v);
    row = r;
    idx = i;
    d = v;
    #1 clk = 1;
    #1 $display("idx=%0d row=%0d d=%b up=%b down=%b blocking=%b scalar=%b", idx, row, d, up_q, down_q, blocking_q, scalar_q);
    clk = 0;
  endtask
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, packed_edge_tb);
    sample(1, 3, 3'b100);
    sample(1, 3, 3'b001);
    sample(0, -1, 3'b110);
    sample(0, -1, 3'b011);
    sample(0, 0, 3'b100);
    sample(0, 0, 3'b001);
    sample(1, 5, 3'b100);
    sample(1, 5, 3'b011);
    sample(0, -5, 3'b010);
    sample(0, 4'bx, 3'b101);
    $finish;
  end
endmodule
