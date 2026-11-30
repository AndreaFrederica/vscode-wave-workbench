// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module tb;
  bit clk;
  always #1 clk = !clk;
  longint unsigned boundary, same, window;

  task automatic emit(input longint unsigned stream, input int user_id, input int payload, input int duration);
    longint unsigned txn;
    txn = $fsdbTrans_begin(stream, "+type+transaction");
    $fsdbTrans_set_label(txn, "request");
    $fsdbTrans_add_attribute(txn, user_id);
    $fsdbTrans_add_attribute(txn, payload);
    #(duration);
    $fsdbTrans_end(txn);
  endtask
  initial begin
    $fsdbDumpfile("compare.fsdb");
    $fsdbDumpvars(0, tb.clk);
    boundary = $fsdbTrans_create_stream_begin("tb.boundary");
    $fsdbTrans_create_stream_end(boundary);
    same = $fsdbTrans_create_stream_begin("tb.same");
    $fsdbTrans_create_stream_end(same);
    window = $fsdbTrans_create_stream_begin("tb.window");
    $fsdbTrans_create_stream_end(window);
    if ($test$plusargs("candidate")) begin
      fork
        #8 emit(boundary, 1, 100, 2);
        #21 emit(boundary, 99, 990, 1);
        #32 emit(boundary, 2, 200, 2);
        #40 emit(boundary, 3, 301, 2);
        #50 emit(boundary, 4, 400, 1);
        #60 emit(boundary, 98, 980, 2);
        #10 emit(same, 2, 200, 2);
        #10 emit(same, 99, 990, 2);
        #10 emit(same, 1, 100, 2);
        #20 emit(same, 4, 401, 2);
        #30 emit(same, 5, 500, 2);
        #40 emit(same, 6, 600, 2);
        #9 emit(window, 1, 100, 2);
        #18 emit(window, 99, 990, 4);
        #21 emit(window, 2, 201, 2);
        #29 emit(window, 3, 300, 1);
        #39 emit(window, 4, 400, 4);
        #55 emit(window, 5, 500, 2);
        #60 emit(window, 6, 600, 2);
      join
    end else begin
      fork
        #10 emit(boundary, 1, 100, 2);
        #30 emit(boundary, 2, 200, 2);
        #40 emit(boundary, 3, 300, 2);
        #50 emit(boundary, 4, 400, 1);
        #10 emit(same, 1, 100, 2);
        #10 emit(same, 2, 200, 2);
        #20 emit(same, 4, 400, 2);
        #30 emit(same, 5, 500, 2);
        #40 emit(same, 6, 600, 2);
        #10 emit(window, 1, 100, 2);
        #20 emit(window, 2, 200, 2);
        #30 emit(window, 3, 300, 5);
        #40 emit(window, 4, 400, 2);
        #50 emit(window, 5, 500, 2);
        #60 emit(window, 6, 600, 2);
      join
    end
    #4 $finish;
  end
endmodule
