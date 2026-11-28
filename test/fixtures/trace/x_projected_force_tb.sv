`timescale 1ns/1ns
module x_partial_force_tb;
  wire [1:4] q;
  reg [1:4] data = 4'b0110;
  assign q = data;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_partial_force_tb, "+all");
    #3 force q[2:3] = 2'bxx;
    #1 release q[2:3];
    #1 force q[1] = 1'bx;
    #1 force q[4] = 1'bx;
    #0 force q[4] = 1'bx;
    #1 release q[1];
    #1 release q[4];
    #1 $finish;
  end
endmodule
