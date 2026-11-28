`timescale 1ns/1ns
module x_delay_tb;
  logic a = 1'b1, b = 1'b1;
  wire q;
  assign q = a;
  assign #2 q = b;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_delay_tb, "+all");
    #4 b = 0;
    #1 b = 1;
    #3 b = 0;
    #3 b = 1;
    #3 $finish;
  end
endmodule
