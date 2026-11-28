// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module transaction_same_tick_tb;
  bit clk;
  always #1 clk = !clk;
  longint unsigned burst_stream, side_stream, record_handle;
  int serial;

  initial begin
    $fsdbDumpfile("same-tick.fsdb");
    $fsdbDumpvars(0, transaction_same_tick_tb.clk);
    burst_stream = $fsdbTrans_create_stream_begin("tb.burst");
    $fsdbTrans_create_stream_end(burst_stream);
    side_stream = $fsdbTrans_create_stream_begin("tb.side");
    $fsdbTrans_create_stream_end(side_stream);
    #5;
    for (int i = 0; i < 10050; i++) begin
      serial = i;
      record_handle = $fsdbTrans_begin(burst_stream, "+type+transaction");
      $fsdbTrans_set_label(record_handle, $sformatf("Packet %0d", i));
      $fsdbTrans_add_attribute(record_handle, serial);
      $fsdbTrans_end(record_handle);
    end
    record_handle = $fsdbTrans_begin(side_stream, "+type+transaction");
    $fsdbTrans_set_label(record_handle, "Side");
    $fsdbTrans_end(record_handle);
    #5 $finish;
  end
endmodule
