`timescale 1ns/1ns
module x_strength_tb;
  tri equal_strength, unequal_strength;
  reg driver_a = 1'b1;
  reg driver_b = 1'b1;
  assign (weak1, weak0) equal_strength = driver_a;
  assign (weak1, weak0) equal_strength = driver_b;
  assign (strong1, strong0) unequal_strength = driver_a;
  assign (weak1, weak0) unequal_strength = driver_b;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_strength_tb, "+all");
    #3 driver_b = 0;
    #3 driver_b = 1;
    #2 $finish;
  end
endmodule
