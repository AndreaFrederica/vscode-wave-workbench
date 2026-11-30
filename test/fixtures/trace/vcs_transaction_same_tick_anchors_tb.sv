// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module tb;
  bit clk;
  always #1 clk = !clk;
  longint unsigned earlymatch, prefix;

  task automatic emit(input longint unsigned stream, input int user_id, input int payload);
    longint unsigned txn;
    txn = $fsdbTrans_begin(stream, "+type+transaction");
    $fsdbTrans_set_label(txn, "request");
    $fsdbTrans_add_attribute(txn, user_id);
    $fsdbTrans_add_attribute(txn, payload);
    #2 $fsdbTrans_end(txn);
  endtask

  initial begin
    bit candidate, prior;
    candidate = $test$plusargs("candidate");
    prior = $test$plusargs("prior");
    $fsdbDumpfile("compare.fsdb");
    $fsdbDumpvars(0, tb.clk);
    earlymatch = $fsdbTrans_create_stream_begin("tb.earlymatch");
    $fsdbTrans_create_stream_end(earlymatch);
    prefix = $fsdbTrans_create_stream_begin("tb.prefix");
    $fsdbTrans_create_stream_end(prefix);
    fork
      #4 emit(earlymatch, 4, candidate && prior ? 41 : 40);
      #4 emit(prefix, 4, candidate && prior ? 41 : 40);
      #10 emit(earlymatch, 1, candidate ? 200 : 100);
      #10 emit(earlymatch, 1, candidate ? 990 : 200);
      if (candidate) #10 emit(earlymatch, 1, 100);
      #10 emit(prefix, 1, 100);
      #10 emit(prefix, 1, 200);
      if (candidate) #10 emit(prefix, 1, 990);
      #20 emit(earlymatch, 7, candidate ? 701 : 700);
      #20 emit(prefix, 7, candidate ? 701 : 700);
      #30 emit(earlymatch, 5, 500);
      #30 emit(prefix, 5, 500);
      #40 emit(earlymatch, 6, 600);
      #40 emit(prefix, 6, 600);
    join
    #2 $finish;
  end
endmodule
