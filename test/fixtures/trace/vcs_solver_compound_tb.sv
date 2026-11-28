// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
typedef struct packed {
  bit [7:0] tag;
  bit [11:0] payload;
} packet_t;
class compound_item;
  rand bit [7:0] fixed_values[2];
  rand bit [7:0] dyn_values[];
  rand bit [7:0] queued_values[$];
  rand packet_t packet;
  rand bit switch_shape;
  constraint limits {
    soft switch_shape == 0;
    fixed_values[0] == 8'h12;
    fixed_values[1] == (switch_shape ? 8'h35 : 8'h34);
    dyn_values.size() == (switch_shape ? 0 : 2);
    if (dyn_values.size() > 0) dyn_values[0] == 8'h12;
    if (dyn_values.size() > 1) dyn_values[1] == 8'h34;
    queued_values.size() == (switch_shape ? 3 : 1);
    if (queued_values.size() > 0) queued_values[0] == 8'h56;
    if (queued_values.size() > 1) queued_values[1] == 8'h78;
    if (queued_values.size() > 2) queued_values[2] == 8'h9a;
    packet.tag == 8'h12;
    packet.payload == (switch_shape ? 12'habf : 12'habc);
  }
endclass
module compound_tb;
  compound_item item = new;
  initial begin
    #2;
    if (!item.randomize()) $fatal(1);
    #2;
    $finish;
  end
endmodule
