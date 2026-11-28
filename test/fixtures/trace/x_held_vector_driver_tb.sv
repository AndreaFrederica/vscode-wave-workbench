`timescale 1ns/1ns
module x_held_vector_driver_tb;
  logic [2:4] first = 3'b100, second = 0, opposing = 0, other = 0;
  tri [2:4] q;
  assign q = {first[2] ? 1'b1 : 1'bz, other[3], first[4] ? 1'b1 : 1'bz};
  assign q = {second[2] ? 1'b1 : 1'bz, 1'bz, second[4] ? 1'b1 : 1'bz};
  assign q = {opposing[2] ? 1'b0 : 1'bz, 1'bz, opposing[4] ? 1'b0 : 1'bz};
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_held_vector_driver_tb, "+all");
    #3 opposing[2] = 1;
    #2 second = 3'b101;
    other[3] = 1;
    #1 first = 3'b001;
    opposing[4] = 1;
    #1 second[4] = 0;
    #1 second[2] = 0;
    #1 opposing = 0;
    #2 $finish;
  end
endmodule
