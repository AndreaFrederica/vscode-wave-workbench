`timescale 1ns/1ns
module native_hold_dut(
  input logic clk, enable, d,
  input logic [1:0] idx,
  input logic [0:2] d_packed,
  output logic q, forced_q,
  output logic [1:0] pair,
  output logic [0:2] packed_q
);
  always @(posedge clk)
    if (enable) begin
      q = d;
      q <= d;
      pair[idx] <= d;
      forced_q = d;
      packed_q <= d_packed;
    end
endmodule
module native_hold_tb;
  bit clk, enable, d;
  logic [1:0] idx;
  logic [0:2] d_packed;
  wire q, forced_q;
  wire [1:0] pair;
  wire [0:2] packed_q;
  native_hold_dut dut(.*);
  task automatic pulse(bit data, logic [1:0] address, bit en);
    d = data;
    d_packed = data ? 3'b101 : 3'b010;
    idx = address;
    enable = en;
    #1 clk = 1;
    #1 clk = 0;
  endtask
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, native_hold_tb);
    pulse(0, 0, 1);
    pulse(0, 0, 1);
    #1 force dut.forced_q = 0;
    pulse(1, 2, 1);
    pulse(1, 1, 0);
    #1 release dut.forced_q;
    pulse(1, 1, 1);
    pulse(1, 1, 1);
    $finish;
  end
endmodule
