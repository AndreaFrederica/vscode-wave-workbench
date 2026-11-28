`timescale 1ns/1ns
module x_multi_force_tb;
  wire q;
  reg d0 = 1'b1;
  reg d1 = 1'b1;
  assign q = d0;
  assign q = d1;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_multi_force_tb, "+all");
    #3 force q = 1'bx;
    #2 release q;
    #1 d1 = 1'b0;
    #1 force q = 1'bx;
    #1 release q;
    #1 d1 = 1'b1;
    #1 $finish;
  end
endmodule
