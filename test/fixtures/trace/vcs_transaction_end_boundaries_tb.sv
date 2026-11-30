`timescale 1ns/1ns
module tb;

  bit clk;
  always #1 clk = !clk;

  longint unsigned s_nested;
  longint unsigned s_reordered;
  longint unsigned s_sameend;
  longint unsigned s_shorter;
  longint unsigned s_open;
  longint unsigned s_openone;
  longint unsigned s_stopgap;

  task automatic emit(input longint unsigned stream, input int user_id, input int duration);
    longint unsigned txn;
    txn = $fsdbTrans_begin(stream, "+type+transaction");
    $fsdbTrans_set_label(txn, "request");
    $fsdbTrans_add_attribute(txn, user_id);
    if (duration >= 0) begin
      #(duration);
      $fsdbTrans_end(txn);
    end
  endtask

  initial begin
    $fsdbDumpfile("compare.fsdb");
    $fsdbDumpvars(0, tb.clk);
    s_nested = $fsdbTrans_create_stream_begin("tb.nested");
    $fsdbTrans_create_stream_end(s_nested);
    s_reordered = $fsdbTrans_create_stream_begin("tb.reordered");
    $fsdbTrans_create_stream_end(s_reordered);
    s_sameend = $fsdbTrans_create_stream_begin("tb.sameend");
    $fsdbTrans_create_stream_end(s_sameend);
    s_shorter = $fsdbTrans_create_stream_begin("tb.shorter");
    $fsdbTrans_create_stream_end(s_shorter);
    s_open = $fsdbTrans_create_stream_begin("tb.open");
    $fsdbTrans_create_stream_end(s_open);
    s_openone = $fsdbTrans_create_stream_begin("tb.openone");
    $fsdbTrans_create_stream_end(s_openone);
    s_stopgap = $fsdbTrans_create_stream_begin("tb.stopgap");
    $fsdbTrans_create_stream_end(s_stopgap);
    if ($test$plusargs("candidate")) begin
      fork
        #6 emit(s_nested, 1, 30);
        #11 emit(s_nested, 2, 2);
        #22 emit(s_nested, 3, 3);
        #44 emit(s_nested, 4, 1);
        #6 emit(s_reordered, 2, 7);
        #8 emit(s_reordered, 1, 17);
        #21 emit(s_reordered, 3, 13);
        #44 emit(s_reordered, 4, 1);
        #4 emit(s_sameend, 9, 11);
        #7 emit(s_sameend, 1, 8);
        #10 emit(s_sameend, 2, 5);
        #24 emit(s_sameend, 3, 3);
        #41 emit(s_sameend, 4, 4);
        #7 emit(s_shorter, 1, 8);
        #11 emit(s_shorter, 3, 4);
        #24 emit(s_shorter, 4, 3);
        #41 emit(s_shorter, 5, 4);
        #6 emit(s_open, 1, -1);
        #11 emit(s_open, 2, 2);
        #24 emit(s_open, 3, 3);
        #41 emit(s_open, 4, 4);
        #6 emit(s_openone, 1, $test$plusargs("close_near_end") ? 43 : 3);
        #11 emit(s_openone, 2, 2);
        #24 emit(s_openone, 3, 3);
        #41 emit(s_openone, 4, 4);
        #2 emit(s_stopgap, 1, 8);
        #7 emit(s_stopgap, 2, 12);
        #9 emit(s_stopgap, 3, 12);
        #31 emit(s_stopgap, 4, 4);
        #41 emit(s_stopgap, 5, 4);
      join
    end else begin
      fork
        #5 emit(s_nested, 1, 30);
        #10 emit(s_nested, 2, 2);
        #20 emit(s_nested, 3, 3);
        #42 emit(s_nested, 4, 3);
        #5 emit(s_reordered, 1, 20);
        #10 emit(s_reordered, 2, 2);
        #20 emit(s_reordered, 3, 13);
        #42 emit(s_reordered, 4, 3);
        #8 emit(s_sameend, 1, 7);
        #9 emit(s_sameend, 2, 6);
        #25 emit(s_sameend, 3, 2);
        #42 emit(s_sameend, 4, 3);
        #8 emit(s_shorter, 1, 7);
        #9 emit(s_shorter, 2, 6);
        #10 emit(s_shorter, 3, 5);
        #25 emit(s_shorter, 4, 2);
        #42 emit(s_shorter, 5, 3);
        #5 emit(s_open, 1, -1);
        #10 emit(s_open, 2, 2);
        #25 emit(s_open, 3, 2);
        #42 emit(s_open, 4, 3);
        #5 emit(s_openone, 1, -1);
        #10 emit(s_openone, 2, 2);
        #25 emit(s_openone, 3, 2);
        #42 emit(s_openone, 4, 3);
        #1 emit(s_stopgap, 1, 9);
        #6 emit(s_stopgap, 2, 12);
        #8 emit(s_stopgap, 3, 12);
        #30 emit(s_stopgap, 4, 5);
        #42 emit(s_stopgap, 5, 3);
      join
    end
  end

  initial begin
    if ($test$plusargs("long_capture")) #60;
    else #50;
    $finish;
  end
endmodule
