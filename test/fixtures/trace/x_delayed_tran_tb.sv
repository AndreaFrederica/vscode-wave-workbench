`timescale 1ns/1ns
module x_delayed_tran_tb;
  logic enable = 1'b0;
  tri q, remote;
  assign q = 1'b1;
  assign remote = 1'b0;
  tranif1 #(2, 3) sw(q, remote, enable);
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_delayed_tran_tb, "+all");
    #4 enable = 1;
    #1 enable = 0;
    #3 enable = 1;
    #3 enable = 0;
    #4 $finish;
  end
endmodule
