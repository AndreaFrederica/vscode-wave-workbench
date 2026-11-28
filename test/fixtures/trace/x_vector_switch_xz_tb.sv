`timescale 1ns/100ps
module x_vector_switch_xz_tb;
  logic high_en = 0, low_en = 0;
  tri [5:3] descending;
  tri [1:3] ascending;
  wire source_one = 1'b1, source_zero = 1'b0;
  wire ascending_one = 1'b1, ascending_zero = 1'b0;
  assign descending[4] = 1'b1;
  assign ascending[2] = 1'b1;

  tranif1 #(2.25, 3.25) descending_high(descending[5], source_one, high_en);
  tranif1 #(3.25, 4.25) descending_low(descending[3], source_zero, low_en);
  tranif1 #(2.25, 3.25) ascending_low(ascending[1], ascending_one, high_en);
  tranif1 #(3.25, 4.25) ascending_high(ascending[3], ascending_zero, low_en);

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_vector_switch_xz_tb, "+all");
    #10 high_en = 1'bx;
    low_en = 1'bz;
    #6 high_en = 1;
    low_en = 1;
    #7 $finish;
  end
endmodule
