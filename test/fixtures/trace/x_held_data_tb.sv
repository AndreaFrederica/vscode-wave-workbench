`timescale 1ns/1ns
module x_held_data_tb;
  logic enabled = 1'b0, data = 1'b0, opposing = 1'b0;
  tri q;
  assign q = 1'b1;
  assign q = enabled ? data : 1'bz;
  assign q = opposing ? 1'b0 : 1'bz;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_held_data_tb, "+all");
    #2 data = 1;
    #1 opposing = 1;
    #2 enabled = 1;
    #1 data = 0;
    #2 enabled = 0;
    #1 data = 1;
    #2 opposing = 0;
    #1 $finish;
  end
endmodule
