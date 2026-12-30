// SPDX-License-Identifier: MPL-2.0
module typed_arbiter #(parameter type T = logic) (
  input T [1:0] data_i,
  input logic sel,
  output T data_o
);
  if (1) begin : gen_arbiter
    T [2:0] data_nodes;
    assign data_nodes[1] = data_i[0];
    assign data_nodes[2] = data_i[1];
    assign data_nodes[0] = sel ? data_nodes[2] : data_nodes[1];
    assign data_o = data_nodes[0];
  end
endmodule

module typed_structs_tb;
  typedef struct packed {
    logic invalid;
    logic overflow;
  } status_t;
  typedef struct packed {
    logic [3:0] result;
    status_t status;
    logic tag;
  } output_t;
  typedef struct packed {
    logic [0:4] payload;
    logic valid;
    logic error;
  } packet_t;
  logic sel;
  output_t [1:0] data;
  packet_t [1:0] packets;
  output_t selected;
  packet_t packet;
  typed_arbiter #(.T(output_t)) u_result(.data_i(data), .sel, .data_o(selected));
  typed_arbiter #(.T(packet_t)) u_packet(.data_i(packets), .sel, .data_o(packet));
  initial begin
`ifdef WITH_FSDB
    if ($test$plusargs("dumpFSDB")) begin
      $fsdbDumpfile("live.fsdb");
      $fsdbDumpvars(0, typed_structs_tb, "+all");
    end else
`endif
    begin
      $dumpfile("live.vcd");
      $dumpvars(0, typed_structs_tb);
    end
    sel = 0;
    data = '0;
    packets = '0;
    #1 data[0] = 7'b0011_01_1;
    packets[0] = 7'b10101_1_0;
    #1 sel = 1;
    #1 data[1] = 7'bx10z_10_1;
    packets[1] = 7'bz01x0_0_1;
    #1 $finish;
  end
endmodule
