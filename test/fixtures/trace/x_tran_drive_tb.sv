`timescale 1ns/1ns
module x_tran_drive_tb;
  logic enable = 1'b0;
  tri q, remote;
  assign q = 1'b1;
  assign remote = 1'b0;
  tranif1 sw(q, remote, enable);
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_tran_drive_tb, "+all");
    #5 enable = 1;
    #3 enable = 0;
    #2 $finish;
  end
endmodule
