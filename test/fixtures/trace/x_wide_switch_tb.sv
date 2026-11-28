`timescale 1ns/100ps
module x_wide_switch_tb;
  logic en0 = 0, en1 = 0, en2 = 0, en3 = 0, en4 = 0, en5 = 0, en6 = 0;
  logic opposing = 0;
  wire q = 1'b1;
  wire peer0, peer1, peer2, peer3, peer4, peer5, peer6;
  assign q = opposing ? 1'b0 : 1'bz;
  assign (weak0, weak1) peer0 = 1'b0, peer1 = 1'b0, peer2 = 1'b0, peer3 = 1'b0, peer4 = 1'b0, peer5 = 1'b0, peer6 = 1'b0;
  assign (weak0, weak1) peer0 = 1'b1, peer1 = 1'b1, peer2 = 1'b1, peer3 = 1'b1, peer4 = 1'b1, peer5 = 1'b1, peer6 = 1'b1;
  tranif1 #(2, 0) path0(q, peer0, en0);
  tranif1 #(2, 0) path1(q, peer1, en1);
  tranif1 #(2, 0) path2(q, peer2, en2);
  tranif1 #(2, 0) path3(q, peer3, en3);
  tranif1 #(2, 0) path4(q, peer4, en4);
  tranif1 #(2, 0) path5(q, peer5, en5);
  tranif1 #(2, 0) path6(q, peer6, en6);

  always @(peer6) $display("peer6 %t %v", $time, peer6);

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_wide_switch_tb, "+all");
    #4 opposing = 1;
    #6 en0 = 1'b1;
    en1 = 1'b1;
    en2 = 1'b1;
    en3 = 1'b1;
    en4 = 1'b1;
    en5 = 1'b1;
    en6 = 1'b1;
    wait ($sformatf("%v", peer0) == "StX" &&
      $sformatf("%v", peer1) == "StX" &&
      $sformatf("%v", peer2) == "StX" &&
      $sformatf("%v", peer3) == "StX" &&
      $sformatf("%v", peer4) == "StX" &&
      $sformatf("%v", peer5) == "StX" &&
      $sformatf("%v", peer6) == "StX");
    en0 = 1'b0;
    en1 = 1'b0;
    en2 = 1'b0;
    en3 = 1'b0;
    en4 = 1'b0;
    en5 = 1'b0;
    en6 = 1'b0;
    #8 opposing = 0;
    #2 $finish;
  end

  initial #23 $fatal(1, "Timed out waiting for endpoints");
endmodule
