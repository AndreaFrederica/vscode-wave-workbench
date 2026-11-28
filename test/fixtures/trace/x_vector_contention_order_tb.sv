`timescale 1ns/1ns
module x_vector_contention_order_tb;
  logic [1:3] a = 3'b011, b = 3'b011;
  wire [1:3] q;
  assign q = a;
  assign q = b;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_vector_contention_order_tb, "+all");
    #3 b = 3'b001;
    #0 b = 3'b101;
    #0 b = 3'b010;
    #0 b = 3'b011;
    #3 $finish;
  end
endmodule
