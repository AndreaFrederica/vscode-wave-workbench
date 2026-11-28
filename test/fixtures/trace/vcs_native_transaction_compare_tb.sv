// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module compare_tb;
  bit clk;
  always #1 clk = !clk;
  longint unsigned requests, tags, noise, messages;
  task automatic record_pair(input int user_id, input int tag_key, input int data);
    longint unsigned request_id, tag_id;
    request_id = $fsdbTrans_begin(requests, "+type+transaction");
    $fsdbTrans_set_label(request_id, "read");
    $fsdbTrans_add_attribute(request_id, user_id);
    $fsdbTrans_add_attribute(request_id, data);
    #1;
    tag_id = $fsdbTrans_begin(tags, "+type+transaction");
    $fsdbTrans_set_label(tag_id, "operation");
    $fsdbTrans_add_attribute(tag_id, tag_key);
    $fsdbTrans_add_relation("parent_child", request_id, tag_id);
    $fsdbTrans_end(tag_id);
    #1;
    $fsdbTrans_end(request_id);
  endtask
  initial begin
    bit candidate;
    longint unsigned nuisance;
    string status;
    candidate = $test$plusargs("candidate");
    $fsdbDumpfile("compare.fsdb");
    $fsdbDumpvars(0, compare_tb.clk);
    requests = $fsdbTrans_create_stream_begin("tb.requests");
    $fsdbTrans_create_stream_end(requests);
    tags = $fsdbTrans_create_stream_begin("tb.tags");
    $fsdbTrans_create_stream_end(tags);
    noise = $fsdbTrans_create_stream_begin("tb.noise");
    $fsdbTrans_create_stream_end(noise);
    if (candidate) begin
      #2;
      nuisance = $fsdbTrans_begin(noise, "+type+transaction");
      $fsdbTrans_end(nuisance);
      #3;
    end else #3;
    record_pair(7, 101, 85);
    #3;
    if (candidate) begin
      record_pair(7, 999, 85);
      #3;
    end
    record_pair(7, 202, candidate ? 86 : 85);

    messages = $fsdbTrans_create_stream_begin("tb.messages");
    $fsdbTrans_create_stream_end(messages);
    status = candidate ? "READY" : "Ready";
    nuisance = $fsdbTrans_begin(messages, "+type+transaction");
    $fsdbTrans_set_label(nuisance, candidate ? "COMPLETE" : "Complete");
    $fsdbTrans_add_attribute(nuisance, status);
    $fsdbTrans_end(nuisance);
    #2;
    $finish;
  end
endmodule
