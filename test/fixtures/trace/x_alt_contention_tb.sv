`timescale 1ns/100ps
module x_alt_contention_tb;
  logic en = 0, drive = 0;
  wire q, remote_zero = 1'b0;
  assign (pull0, pull1) q = drive ? 1'b1 : 1'bz;
  rtran fixed_path(q, remote_zero);
  tranif1 #(2.3, 3.3) uncertain_path(q, remote_zero, en);

  always @(q) $display("q %t %v", $time, q);

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_alt_contention_tb, "+all");
    if ($test$plusargs("held")) begin
      #7 drive = 1;
      #3 en = 1'bx;
      #8 en = 0;
    end else begin
      #10 en = 1'bx;
      #4 drive = 1;
      #4 en = 0;
    end
    #5 $finish;
  end
endmodule
