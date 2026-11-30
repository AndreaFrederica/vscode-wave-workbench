// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module tb;
  bit clk;
  always #1 clk = !clk;
  longint unsigned stream;
  task automatic emit(input string name, input int user_id, input int payload);
    longint unsigned txn;
    txn = $fsdbTrans_begin(stream, "+type+transaction");
    $fsdbTrans_set_label(txn, name);
    $fsdbTrans_add_attribute(txn, user_id);
    $fsdbTrans_add_attribute(txn, payload);
    #1;
    $fsdbTrans_end(txn);
  endtask
  initial begin
    bit candidate;
    candidate = $test$plusargs("candidate");
    $fsdbDumpfile("compare.fsdb");
    $fsdbDumpvars(0, tb.clk);
    stream = $fsdbTrans_create_stream_begin("tb.requests");
    $fsdbTrans_create_stream_end(stream);
    #2 emit("first", 1, 10);
    #7;
    if (candidate) begin
      emit("retry", 9, 99);
      #19;
    end else #20;
    emit("last", 2, candidate ? 21 : 20);
    #2 $finish;
  end
endmodule
