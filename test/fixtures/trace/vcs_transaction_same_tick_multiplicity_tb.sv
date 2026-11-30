// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module tb;
  bit clk;
  always #1 clk = !clk;
  longint unsigned stream;

  task automatic emit(input int user_id, input int payload);
    longint unsigned handle;
    handle = $fsdbTrans_begin(stream, "+type+transaction");
    $fsdbTrans_set_label(handle, "request");
    $fsdbTrans_add_attribute(handle, user_id);
    $fsdbTrans_add_attribute(handle, payload);
    #2 $fsdbTrans_end(handle);
  endtask

  initial begin
    int count;
    bit candidate, distinguish;
    candidate = $test$plusargs("candidate");
    if (!$value$plusargs("count=%d", count)) count = candidate ? 3 : 2;
    distinguish = $test$plusargs("distinguish");
    $fsdbDumpfile("compare.fsdb");
    $fsdbDumpvars(0, tb.clk);
    stream = $fsdbTrans_create_stream_begin("tb.requests");
    $fsdbTrans_create_stream_end(stream);
    fork
      #10 emit(1, distinguish ? (candidate ? 991 : 992) : 100);
      if (count >= 2) #10 emit(1, 100);
      if (count >= 3) #10 emit(1, 100);
      if (count >= 4) #10 emit(1, 100);
      #20 emit(1, candidate ? 701 : 700);
      #30 emit(1, 500);
      #40 emit(6, 600);
    join
    #2 $finish;
  end
endmodule
