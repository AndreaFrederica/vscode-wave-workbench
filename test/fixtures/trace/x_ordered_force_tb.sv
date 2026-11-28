`timescale 1ns/1ns
module x_ordered_force_tb;
  wire q;
  reg data = 0;
  assign q = data;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_ordered_force_tb, "+all");
    #5 force q = 1'bx;
    #0 release q;
    #0 force q = 1'bx;
    #0 release q;
    #0 data = 1'bx;
    #0 data = 1'b0;
    #0 force q = 1'bx;
    #2 release q;
    #2 $finish;
  end
endmodule
