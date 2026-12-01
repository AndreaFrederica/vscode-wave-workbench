`timescale 1ns/1ns
module tb;
  bit clk;
  always #1 clk = !clk;

  task automatic record_stream(input string name, input int ends[$]);
    longint unsigned stream;
    longint unsigned txn;
    int previous_end = 0;
    stream = $fsdbTrans_create_stream_begin(name);
    $fsdbTrans_create_stream_end(stream);
    foreach (ends[i]) begin
      #(ends[i] - previous_end - 1);
      txn = $fsdbTrans_begin(stream, "+type+transaction");
      $fsdbTrans_set_label(txn, "request");
      #1 $fsdbTrans_end(txn);
      previous_end = ends[i];
    end
  endtask

  initial begin
    $fsdbDumpfile("compare.fsdb");
    $fsdbDumpvars(0, tb.clk);
    if ($test$plusargs("candidate")) begin
      fork
        record_stream("tb.after", '{33, 37, 39, 42, 51, 62});
        record_stream("tb.early", '{9, 21, 33, 42, 51, 62});
        record_stream("tb.threebyfour", '{7, 18, 30, 37, 42, 51, 62});
        record_stream("tb.referencegap", '{12, 32, 42, 51});
        record_stream("tb.referencegaptail", '{12, 32, 42, 51});
        record_stream("tb.referencegapdouble", '{12, 32, 42, 51});
        record_stream("tb.competitive", '{12, 32, 42, 51});
        record_stream("tb.competitivenotail", '{12, 32, 42, 51});
        record_stream("tb.competitiveadjacent", '{11, 13, 32, 42, 51});
        record_stream("tb.competitivecross", '{4, 6, 12, 32, 42, 51});
        record_stream("tb.competitiveterminal", '{10, 20, 30, 50});
      join
    end else begin
      fork
        record_stream("tb.after", '{12, 32, 42, 51});
        record_stream("tb.early", '{12, 32, 42, 51});
        record_stream("tb.threebyfour", '{12, 22, 32, 42, 51});
        record_stream("tb.referencegap", '{10, 22, 34, 42, 51});
        record_stream("tb.referencegaptail", '{10, 22, 34, 42, 51, 62});
        record_stream("tb.referencegapdouble", '{10, 19, 22, 34, 42, 51, 62});
        record_stream("tb.competitive", '{10, 14, 18, 22, 34, 42, 51, 62});
        record_stream("tb.competitivenotail", '{12, 14, 18, 22, 34, 42, 51});
        record_stream("tb.competitiveadjacent", '{10, 12, 14, 18, 22, 34, 42, 51, 62});
        record_stream("tb.competitivecross", '{4, 10, 14, 18, 22, 34, 42, 51, 62});
        record_stream("tb.competitiveterminal", '{10, 20, 30, 46, 49, 51, 55, 59, 69});
      join
    end
    #5 $finish;
  end
endmodule
