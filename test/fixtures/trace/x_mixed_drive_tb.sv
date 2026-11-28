`timescale 1ns/1ns
module x_mixed_drive_tb;
  logic a = 1'b1, b = 1'b0, enable_b = 1'b0;
  tri q;
  assign q = a;
  bufif1 g_b(q, b, enable_b);
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_mixed_drive_tb, "+all");
    #5 enable_b = 1;
    #3 enable_b = 0;
    #2 $finish;
  end
endmodule
