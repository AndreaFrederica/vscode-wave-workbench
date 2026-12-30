// SPDX-License-Identifier: MPL-2.0
interface lane_if #(parameter int BASE = 1);
  localparam int HI = BASE + 1;
  logic [7:0] data, split;
  logic [0:7] ascending;
  modport sender(output .tx(data[BASE +: 2]), output .up(ascending[HI -: 2]),
                 output .pair({split[BASE], split[HI]}));
  modport receiver(input .rx(data[BASE + 1:BASE]), input .up(ascending[BASE:HI]),
                   input .pair({split[BASE], split[HI]}));
endinterface

module lane_writer(input logic [1:0] payload, lane_if.sender lane);
  assign lane.tx = payload;
  assign lane.up = payload;
  assign lane.pair = payload;
endmodule

module lane_reader(lane_if.receiver lane, output wire [1:0] payload, up, pair);
  assign payload = lane.rx;
  assign up = lane.up;
  assign pair = lane.pair;
endmodule

module param_tb;
  logic [1:0] a = 2'b00, b = 2'b10;
  wire [1:0] p, q, p_up, q_up, p_pair, q_pair;
  lane_if low();
  lane_if #(.BASE(5)) high();
  lane_writer wa(a, low), wb(b, high);
  lane_reader ra(low, p, p_up, p_pair), rb(high, q, q_up, q_pair);
  initial begin
    $dumpfile("param.vcd"); $dumpvars(0, param_tb);
    $fsdbDumpfile("param.fsdb"); $fsdbDumpvars(0, param_tb);
    #1 a = 2'b11;
    #2 b = 2'b01;
    #1 if ({p, p_up, p_pair} !== {3{a}} || {q, q_up, q_pair} !== {3{b}})
      $fatal(1, "Unexpected modport mapping");
    $finish;
  end
endmodule
