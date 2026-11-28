// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module relation_tb;
  bit clk;
  always #1 clk = !clk;
  longint unsigned requests, tags, noise;
  task automatic endpoint(input longint unsigned owner, input longint unsigned stream, input int tag_key, input bit omit);
    longint unsigned item;
    item = $fsdbTrans_begin(stream, "+type+transaction");
    if (!omit) $fsdbTrans_add_attribute(item, tag_key);
    $fsdbTrans_add_relation("parent_child", owner, item);
    $fsdbTrans_end(item);
  endtask
  task automatic request(input int user_id, input int first_key, input int second_key, input bit omit_second);
    longint unsigned owner;
    owner = $fsdbTrans_begin(requests, "+type+transaction");
    $fsdbTrans_set_label(owner, "Read");
    $fsdbTrans_add_attribute(owner, user_id);
    #1;
    endpoint(owner, tags, first_key, 0);
    endpoint(owner, noise, 42, 1);
    endpoint(owner, tags, second_key, omit_second);
    #1;
    $fsdbTrans_end(owner);
  endtask
  initial begin
    bit candidate, incomplete;
    candidate = $test$plusargs("candidate");
    incomplete = $test$plusargs("incomplete");
    $fsdbDumpfile("compare.fsdb");
    $fsdbDumpvars(0, relation_tb.clk);
    requests = $fsdbTrans_create_stream_begin("tb.requests");
    $fsdbTrans_create_stream_end(requests);
    tags = $fsdbTrans_create_stream_begin("tb.tags");
    $fsdbTrans_create_stream_end(tags);
    noise = $fsdbTrans_create_stream_begin("tb.noise");
    $fsdbTrans_create_stream_end(noise);
    if (candidate) #5; else #3;
    request(7, 101, 101, 0);
    #3;
    if (candidate) begin
      request(7, 101, 999, 0);
      #3;
    end
    request(7, candidate ? 303 : 202, candidate ? 202 : 303, incomplete);
    #2;
    $finish;
  end
endmodule
