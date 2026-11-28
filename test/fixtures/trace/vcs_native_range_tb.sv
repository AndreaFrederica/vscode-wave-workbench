`timescale 1ns/1ns
module range_dut(input logic clk, input logic signed [3:0] si, input logic [2:0] ui, data,
                 output logic [7:0] up, down, fixed_q, bit_q,
                 output logic [0:7] asc);
  always @(posedge clk) begin
    up[si +: 3] <= data;
    down[si -: 3] = data;
    asc[ui +: 3] <= data;
    fixed_q[7:5] <= data;
    bit_q[si] <= data[0];
  end
endmodule
module range_tb;
  bit clk;
  logic signed [3:0] si = -1;
  logic [2:0] ui = 6, data = 3'b110;
  wire [7:0] up, down, fixed_q, bit_q;
  wire [0:7] asc;
  range_dut dut(.*);
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, range_tb);
    #1 clk = 1;
    #1 clk = 0;
    si = 0; ui = 7; data = 3'b001;
    #1 clk = 1;
    #1 clk = 0;
    si = 4'bx1z0; ui = 3'b1x0; data = 3'bx1z;
    #1 clk = 1;
    #1 $finish;
  end
endmodule
