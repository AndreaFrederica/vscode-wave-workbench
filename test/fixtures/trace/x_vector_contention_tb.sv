`timescale 1ns/1ns
module x_vector_contention_tb;
  logic [1:3] a = 3'b011, b = 3'b011;
  wire [1:3] q;
  assign q = a;
  assign #2 q = b;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_vector_contention_tb, "+all");
    #3 b = 3'b001;
    #3 b = 3'b101;
    #3 b = 3'b011;
    #3 $finish;
  end
endmodule
