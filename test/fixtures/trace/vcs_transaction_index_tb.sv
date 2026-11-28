// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module transaction_index_tb;
  longint unsigned primary, secondary, spanning, open_record, record_handle;
  int serial;

  initial begin
    primary = $fsdbTrans_create_stream_begin("tb.bus");
    $fsdbTrans_create_stream_end(primary);
    secondary = $fsdbTrans_create_stream_begin("tb.noise");
    $fsdbTrans_create_stream_end(secondary);
    spanning = $fsdbTrans_begin(primary, "+type+transaction");
    $fsdbTrans_set_label(spanning, "long");
    #1 open_record = $fsdbTrans_begin(primary, "+type+transaction");
    $fsdbTrans_set_label(open_record, "unfinished");
    for (int i = 0; i < 12000; i++) begin
      if (i % 3 == 0) #1;
      serial = i;
      record_handle = $fsdbTrans_begin(primary, "+type+transaction");
      $fsdbTrans_add_attribute(record_handle, serial);
      if (i == 8701) begin
        if ($test$plusargs("alternate"))
          $fsdbTrans_set_label(record_handle, "alternate");
        else
          $fsdbTrans_set_label(record_handle, "boundary");
      end
      $fsdbTrans_end(record_handle);
      record_handle = $fsdbTrans_begin(secondary, "+type+transaction");
      $fsdbTrans_end(record_handle);
    end
    #2 $fsdbTrans_end(spanning);
    $finish;
  end
endmodule
