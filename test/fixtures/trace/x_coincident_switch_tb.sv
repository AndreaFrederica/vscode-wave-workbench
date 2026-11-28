`timescale 1ns/100ps
module x_coincident_switch_tb;
  logic en0 = 0, en1 = 0, opposing = 0;
  wire q = 1'b1, peer0, peer1;
  assign q = opposing ? 1'b0 : 1'bz;
  assign (weak0, weak1) peer0 = 1'b0, peer1 = 1'b0;
  assign (weak0, weak1) peer0 = 1'b1, peer1 = 1'b1;
  tranif1 #(2, 0) path0(q, peer0, en0);
  tranif1 #(2, 0) path1(q, peer1, en1);

  always @(peer0) $display("peer0 %t %v", $time, peer0);
  always @(peer1) $display("peer1 %t %v", $time, peer1);
  initial if ($test$plusargs("cancel_second")) #12 en1 = 0;

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_coincident_switch_tb, "+all");
    #4 opposing = 1;
    #6 en0 = 1;
    en1 = 1;
    wait ($sformatf("%v", peer0) == "StX" &&
      ($test$plusargs("cancel_second") || $sformatf("%v", peer1) == "StX"));
    en0 = 0;
    en1 = 0;
    #8 opposing = 0;
    #2 $finish;
  end

  initial #23 $fatal(1, "Timed out waiting for endpoints");
endmodule
