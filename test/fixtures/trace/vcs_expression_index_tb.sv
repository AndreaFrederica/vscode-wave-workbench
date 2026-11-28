`timescale 1ns/1ns
module expression_index_dut(
  input logic clk, row, flip,
  input logic signed [3:0] start, offset,
  input logic [1:0] data,
  output logic [1:0][3:0] matrix_q, side_q,
  output logic [7:0] scalar_q,
  output logic [31:0] calls = 0
);
  function automatic bit next_row();
    calls++;
    return row;
  endfunction
  always @(posedge clk) matrix_q[row ^ flip][2:1] <= data;
  always @(posedge clk) scalar_q[start + offset +: 2] <= data;
  always @(posedge clk) side_q[next_row() ^ flip][2:1] <= data;
endmodule
module expression_index_tb;
  bit clk, row, flip;
  logic signed [3:0] start, offset;
  logic [1:0] data;
  wire [1:0][3:0] matrix_q, side_q;
  wire [7:0] scalar_q;
  wire [31:0] calls;
  expression_index_dut dut(.*);
  task automatic pulse(bit r, f, logic signed [3:0] s, o, logic [1:0] d);
    row = r;
    flip = f;
    start = s;
    offset = o;
    data = d;
    #1 clk = 1;
    #1 clk = 0;
  endtask
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, expression_index_tb);
    pulse(0, 1, 2, 1, 2'b01);
    pulse(0, 1, 2, 1, 2'b10);
    pulse(1, 1, 0, -1, 2'b11);
    pulse(1, 1, 0, -1, 2'b00);
    pulse(1, 0, 4'bx, 0, 2'b11);
    if (calls != 5) $fatal(1, "Unexpected index evaluations %d", calls);
    $finish;
  end
endmodule
