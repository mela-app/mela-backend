import { IsBoolean } from 'class-validator';

/** Who can record the live, for everyone at once: true - every viewer; false - nobody but those allowed one by one. */
export class UpdateRecordingDto {
  @IsBoolean()
  allowed!: boolean;
}
