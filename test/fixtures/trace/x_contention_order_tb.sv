`timescale 1ns/1ns
module x_contention_order_tb;
  logic a = 1'b1, b = 1'b1;
  wire q;
  assign q = a;
  assign q = b;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_contention_order_tb, "+all");
    #3 b = 0;
    #0 b = 1;
    #0 a = 0;
    #0 force q = 1'bx;
    #0 release q;
    #0 a = 1;
    #1 $finish;
  end
endmodule
