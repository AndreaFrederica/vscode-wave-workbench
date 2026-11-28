`timescale 1ns/1ns
module outer_slice_dut(
  input logic clk, alternate,
  input logic [7:0] data, rival,
  output logic [0:1][3:0] all_q, competition_q, ambiguous_a, ambiguous_b,
  output logic [2:0][3:0] partial_q,
  output logic [0:1][2:0][3:0] nested_q
);
  always @(posedge clk) all_q[0:1] <= data;
  always @(posedge clk) partial_q[2:1] = data;
  always @(posedge clk) nested_q[1][2:1] <= data;
  always @(posedge clk) begin ambiguous_a[0:1] <= data; ambiguous_b[0:1] <= data; end
  always @(posedge clk) begin
    competition_q[0:1] = data;
    if (alternate) competition_q <= rival;
  end
endmodule
module outer_slice_tb;
  bit clk, alternate;
  logic [7:0] data, rival;
  wire [0:1][3:0] all_q, competition_q, ambiguous_a, ambiguous_b;
  wire [2:0][3:0] partial_q;
  wire [0:1][2:0][3:0] nested_q;
  outer_slice_dut dut(.*);
  task automatic pulse(logic [7:0] d, logic [7:0] r, bit competing);
    data = d;
    rival = r;
    alternate = competing;
    #1 clk = 1;
    #1 clk = 0;
  endtask
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, outer_slice_tb);
    pulse(8'h51, 8'he3, 0);
    pulse(8'ha7, 8'h10, 0);
    pulse(8'h06, 8'hc9, 1);
    pulse(8'h06, 8'h06, 1);
    $finish;
  end
endmodule
