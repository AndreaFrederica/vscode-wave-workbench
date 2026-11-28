`timescale 1ns/100ps
module x_strength_switch_tb;
  logic en = 0, opposing = 0;
  wire q = 1'b1, peer;
  assign q = opposing ? 1'b0 : 1'bz;
  assign (weak0, weak1) peer = 1'b0;
  assign (weak0, weak1) peer = 1'b1;
  tranif1 path(q, peer, en);

  wire delayed_q, delayed_peer, bias = 1'b1;
  assign delayed_q = opposing ? 1'b0 : 1'bz;
  assign (weak0, weak1) delayed_peer = 1'b0;
  assign (weak0, weak1) delayed_peer = 1'b1;
  tranif1 #(1, 1) settled_bias(delayed_q, bias, 1'b1);
  tranif1 delayed_path(delayed_q, delayed_peer, en);

  always @(peer) $display("peer %t %b %v", $time, peer, peer);
  always @(delayed_peer) $display("delayed_peer %t %b %v", $time, delayed_peer, delayed_peer);

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_strength_switch_tb, "+all");
    #4 opposing = 1;
    #6 en = 1;
    if ($test$plusargs("inactive")) #0;
    else wait ($sformatf("%v", peer) == "StX" && $sformatf("%v", delayed_peer) == "StX");
    en = 0;
    #8 opposing = 0;
    #2 $finish;
  end

  initial #21 $fatal(1, "Timed out waiting for switch strengths");
endmodule
