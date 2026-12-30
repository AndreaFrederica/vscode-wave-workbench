// SPDX-License-Identifier: MPL-2.0
`timescale 1ps/1ps

package commands;
  localparam int unsigned WIDTH = 4;
  typedef enum logic [WIDTH-1:0] { Idle = 'd0, Start = 'd9 } op_t;
endpackage

module enum_pipeline #(parameter int unsigned Stages = 0) (
  input commands::op_t op_i,
  input wire enable,
  output wire [3:0] op_o,
  output wire valid
);
  commands::op_t [0:Stages] ops;
  logic [0:Stages] ready;
  assign ops[0] = op_i;
  assign ready[Stages] = enable;
  for (genvar i = 0; i < Stages; ++i) begin : lanes
    logic local_enable;
    assign local_enable = ready[i+1];
    assign ready[i] = local_enable;
    assign ops[i+1] = ops[i];
  end
  assign op_o = ops[Stages];
  assign valid = ready[0];
endmodule

module x_enum_pipeline_tb;
  commands::op_t op = commands::Idle;
  logic enable = 0;
  wire [3:0] bypass_op, staged_op;
  wire bypass_valid, staged_valid;
  enum_pipeline bypass (op, enable, bypass_op, bypass_valid);
  enum_pipeline #(.Stages(1)) staged (op, enable, staged_op, staged_valid);
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_enum_pipeline_tb, "+all");
    #1 enable = 1;
    #1 op = commands::Start;
    #1 if (!bypass_valid || !staged_valid || bypass_op != 9 || staged_op != 9) $fatal;
    #1 $finish;
  end
endmodule
