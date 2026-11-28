`timescale 1ns/1ns
module x_vector_force_tb;
  wire [1:3] q;
  reg [1:3] data = 3'b010;
  assign q = data;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_vector_force_tb, "+all");
    #5 force q = 3'bx1x;
    #0 release q;
    #0 data = 3'bx10;
    #0 data = 3'b010;
    #0 force q = 3'b0x0;
    #2 release q;
    #2 $finish;
  end
endmodule
