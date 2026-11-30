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
    bit candidate, matrix;
    candidate = $test$plusargs("candidate");
    matrix = $test$plusargs("matrix");
    $fsdbDumpfile("compare.fsdb");
    $fsdbDumpvars(0, tb.clk);
    stream = $fsdbTrans_create_stream_begin("tb.requests");
    $fsdbTrans_create_stream_end(stream);
    #2;
    if (matrix) begin
      for (int i = 1; i <= 12; i++) begin
        if (candidate && i == 3) begin
          for (int retry_id = 2001; retry_id <= 2003; retry_id++)
            emit("retry", retry_id, 99);
        end else #3;
        if (candidate && i == 7) #1;
        else emit("request", i, (candidate && (i == 4 || i == 5)) ? 10000+i : i);
        #1;
      end
    end else begin
      for (int i = 1; i <= 1200; i++) begin
        if (candidate && (i == 3 || i == 503 || i == 1003))
          emit("retry", 2000+i, 99);
        else #1;
        emit("request", i, (candidate && i % 100 == 4) ? 10000+i : i);
        #1;
      end
    end
    #2 $finish;
  end
endmodule
